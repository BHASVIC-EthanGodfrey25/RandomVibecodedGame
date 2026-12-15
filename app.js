import {initializeApp} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {getAuth,signInAnonymously} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {getFirestore,doc,collection,setDoc,updateDoc,getDoc,getDocs,onSnapshot,runTransaction,writeBatch,increment,arrayUnion} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {firebaseConfig,APP_NAME} from "./firebase-config.js";
import {DATASETS} from "./words.js";

/* Firestore model
 rooms/{code}: {hostId, phase: lobby|custom|wheel|spinning|turn|reveal|final, round, config:{rounds,secs,cat},
   wheel:[uid remaining], usedIdx:[dataset words used], spin:{pick,list,at}, turn:{actor,word,hint,startedAt,endsAt,results:{uid:{pts,rank,t}}}}
 rooms/{code}/players/{uid}: {name, score, joinedAt, entries:[{t,k}], locked}
 rooms/{code}/words/{id}: {text, type:'Person'|'Object', author, used}  (custom mode pool) */

const $=s=>document.querySelector(s),app=$('#app'),on=(s,e,f)=>$(s)?.addEventListener(e,f);
const fb=initializeApp(firebaseConfig),auth=getAuth(fb),db=getFirestore(fb);
let uid,code,room,players=[],unsubs=[],lastKey='',busy=0,lastSec=-1,buzzed=0,hoBusy=0;
const rref=()=>doc(db,'rooms',code),pref=id=>doc(db,'rooms',code,'players',id||uid),wcol=()=>collection(db,'rooms',code,'words');
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const toast=m=>{const t=$('#toast');t.textContent=m;t.className='show';setTimeout(()=>t.className='',2200)};
const isHost=()=>room?.hostId===uid,me=()=>players.find(p=>p.id===uid);
const name=id=>esc(players.find(p=>p.id===id)?.name||'?');
// ---- haptics (Android vibrates; iPhone 18+ gets a light tick via a hidden switch)
const lab=document.createElement('label');lab.innerHTML='<input type=checkbox switch>';lab.style.cssText='position:fixed;left:-99px;opacity:0';document.body.append(lab);
const buzz=v=>{try{navigator.vibrate?navigator.vibrate(v):lab.click()}catch{}};
const hue=s=>[...s].reduce((a,c)=>a+c.charCodeAt(0)*7,0)%360;
const RL=[['A','Waterfall','Everyone drinks. Nobody stops until the person before them stops.'],['2','You','Pick someone to drink.'],['3','Me','You drink.'],['4','Floor','Last to touch the floor drinks.'],['5','Thumb master','Put your thumb on the table any time. Last to copy drinks.'],['6','Social','Everyone drinks.'],['7','Heaven','Last to point at the sky drinks.'],['8','Mate','Pick a drinking buddy. They drink when you do.'],['9','Rhyme','Say a word, go round rhyming. First to fail drinks.'],['10','Categories','Pick a category. First to run out drinks.'],['J','Make a rule','Invent a rule everyone follows until the next Jack.'],['Q','Question master','Anyone who answers your questions drinks.'],['K',"King's cup",'Pour into the middle cup. The 4th King drinks it all.']],RULES=Object.fromEntries(RL.map(r=>[r[0],[r[1],r[2]]]));
const wn=id=>room.teams?.[id]?room.teams[id].map(x=>players.find(p=>p.id===x)?.name||'?').join(' & '):players.find(p=>p.id===id)?.name||'?';
// ---- presence
const alive=p=>Date.now()-(p.seen||p.joinedAt)<15000,gs=id=>{const t=room?.turn;return t&&id!==t.actor&&(!t.team||t.team.includes(id))},needed=()=>players.filter(p=>gs(p.id)&&alive(p)).length;
// ---- sound (Web Audio, no files)
let ac,muted=localStorage.mute==='1';
const snd=(f,d=.12,ty='sine',v=.15,at=0)=>{if(muted||!ac)return;try{const o=ac.createOscillator(),g=ac.createGain(),t0=ac.currentTime+at;o.type=ty;o.frequency.setValueAtTime(f,t0);g.gain.setValueAtTime(v,t0);g.gain.exponentialRampToValueAtTime(.001,t0+d);o.connect(g);g.connect(ac.destination);o.start(t0);o.stop(t0+d)}catch{}};
const SFX={tick:()=>snd(880,.08,'square',.08),start:()=>snd(520,.15,'triangle',.2),end:()=>snd(200,.5,'sawtooth',.2),clack:()=>snd(300,.04,'square',.1),ding:()=>{snd(660,.15,'triangle',.2);snd(990,.25,'triangle',.2,.12)},drink:()=>{snd(220,.25,'sawtooth',.15);snd(165,.4,'sawtooth',.15,.2)},win:()=>[523,659,784,1047].forEach((f,i)=>snd(f,.25,'triangle',.2,i*.15))};
document.addEventListener('pointerdown',()=>{try{ac=ac||new(window.AudioContext||window.webkitAudioContext)();ac.resume()}catch{}});
const pool=c=>c.cat==='paste'?(c.list||[]).map(w=>({w,h:'Mixed'})):(c.packs||[c.cat]).flatMap(k=>DATASETS[k].items.map(w=>({w,h:DATASETS[k].label})));
function confetti(n=40){for(let i=0;i<n;i++){const e=document.createElement('i');e.className='cf';e.style.cssText=`left:${Math.random()*100}vw;background:hsl(${Math.random()*360} 90% 60%);animation-delay:${Math.random()*.6}s;--dx:${(Math.random()-.5)*160}px`;document.body.append(e);setTimeout(()=>e.remove(),3200)}}
// ---- QR join (phone camera opens ?join=CODE)
let qrLib;const loadQR=()=>qrLib||(qrLib=new Promise(r=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';s.onload=()=>r(window.qrcode);s.onerror=()=>r(null);document.head.append(s)}));
async function showQR(){const q=await loadQR(),el=$('#qr');if(!el||!q)return;const x=q(0,'M');x.addData(location.origin+location.pathname+'?join='+code);x.make();el.innerHTML=`<img alt="Join QR" src="${x.createDataURL(6,2)}">`}

// ---- fuzzy matching
const norm=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/&/g,'and').replace(/[^a-z0-9 ]/g,'').replace(/\b(the|a|an)\b/g,'').replace(/\s+/g,' ').trim();
function lev(a,b){const d=Array.from({length:a.length+1},(_,i)=>[i]);for(let j=1;j<=b.length;j++)d[0][j]=j;for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++)d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));return d[a.length][b.length]}
function match(g,w){g=norm(g);w=norm(w);if(!g)return false;return g===w||lev(g,w)<=(w.length<=4?0:w.length<=8?1:2)}

// ---- room lifecycle
function enter(c){code=c;localStorage.code=c;unsubs.forEach(u=>u());lastKey='';unsubs=[
  onSnapshot(rref(),s=>{if(!s.exists())return leave();room=s.data();render()}),
  onSnapshot(collection(db,'rooms',c,'players'),s=>{players=s.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>a.joinedAt-b.joinedAt);render()})]}
function leave(){unsubs.forEach(u=>u());unsubs=[];room=null;code=null;delete localStorage.code;lastKey='';home()}
const newPlayer=n=>({name:n,score:0,joinedAt:Date.now(),entries:[],locked:false});
async function create(n,mode='charades'){const c=Array.from({length:4},()=>'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.random()*24|0]).join('');code=c;
  await setDoc(rref(),{hostId:uid,mode,phase:'lobby',round:0,config:{rounds:3,secs:60,cat:'mix',packs:Object.keys(DATASETS)},wheel:[],usedIdx:[],spin:null,turn:null});await setDoc(pref(),newPlayer(n));enter(c)}
async function join(n,c){c=c.toUpperCase().trim();code=c;const s=await getDoc(rref());
  if(!s.exists()){code=null;return toast('Room not found')}
  const m=await getDoc(pref());if(!m.exists()&&s.data().phase!=='lobby'){code=null;return toast('Game already started')}
  m.exists()?await updateDoc(pref(),{name:n}):await setDoc(pref(),newPlayer(n));enter(c)}

// ---- host actions
const cfgSave=()=>{const cat=$('#cat').value;$('#packs').style.display=cat==='mix'?'':'none';$('#pl').style.display=cat==='paste'?'':'none';return updateDoc(rref(),{config:{rounds:+$('#rounds').value,secs:+$('#secs').value,cat,packs:[...document.querySelectorAll('#packs input:checked')].map(i=>i.value),list:$('#pl').value.split('\n').map(x=>x.trim()).filter(Boolean)}})};
const newRound=n=>{const pm=room.mode==='pairs';let teams=room.teams||null;if(pm&&n===1){const ids=players.map(p=>p.id).sort(()=>Math.random()-.5);teams={};ids.forEach((id,i)=>{const k='t'+Math.min(i>>1,(ids.length>>1)-1);(teams[k]=teams[k]||[]).push(id)})}return updateDoc(rref(),{phase:'wheel',round:n,teams,wheel:pm?Object.keys(teams):players.map(p=>p.id),spin:null,turn:null})};
async function start(){if(players.length<4)return toast('Need 4+ players');const c=room.config;if(c.cat==='mix'&&!(c.packs||[]).length)return toast('Pick a pack');if(c.cat==='paste'&&(c.list||[]).length<c.rounds*players.length)return toast('Need '+c.rounds*players.length+' words');room.config.cat==='custom'?updateDoc(rref(),{phase:'custom'}):newRound(1)}
async function beginCustom(){const b=writeBatch(db);players.forEach(p=>p.entries.forEach(e=>b.set(doc(wcol()),{text:e.t,type:e.k,author:p.id,used:false})));await b.commit();newRound(1)}
function spin(){const w=room.wheel,pick=w[Math.random()*w.length|0];updateDoc(rref(),{phase:'spinning',spin:{pick,list:w,at:Date.now()},wheel:w.filter(x=>x!==pick)})}
async function beginTurn(){const pick=room.spin.pick,team=room.teams?.[pick],actor=team?team[Math.random()*team.length|0]:pick,c=room.config;let word,hint,idx=null;
  if(c.cat==='custom'){const s=await getDocs(wcol());let u=s.docs.filter(d=>!d.data().used);const ok=u.filter(d=>d.data().author!==actor);u=ok.length?ok:u;const d=u[Math.random()*u.length|0];word=d.data().text;hint=d.data().type;await updateDoc(d.ref,{used:true})}
  else{const it=pool(c),f0=it.map((_,i)=>i).filter(i=>!room.usedIdx.includes(i)),free=f0.length?f0:it.map((_,i)=>i);idx=free[Math.random()*free.length|0];word=it[idx].w;hint=it[idx].h}
  const now=Date.now();await updateDoc(rref(),{phase:'turn',...(idx!=null?{usedIdx:arrayUnion(idx)}:{}),turn:{actor,team:team||null,word,hint,startedAt:now,endsAt:now+c.secs*1000,results:{}}})}
const next=()=>room.wheel.length?updateDoc(rref(),{phase:'wheel',spin:null,turn:null}):room.round<room.config.rounds?newRound(room.round+1):updateDoc(rref(),{phase:'final'});
async function again(){const b=writeBatch(db);(await getDocs(wcol())).forEach(d=>b.delete(d.ref));players.forEach(p=>b.update(pref(p.id),{score:0,entries:[],locked:false}));b.update(rref(),{phase:'lobby',fire:null,teams:null,round:0,wheel:[],usedIdx:[],spin:null,turn:null});await b.commit()}

// ---- player actions
function lock(){const w=[...document.querySelectorAll('.w')],k=[...document.querySelectorAll('.k')],e=w.map((x,i)=>({t:x.value.trim(),k:k[i].value}));if(e.some(x=>!x.t))return toast('Fill every word');updateDoc(pref(),{entries:e,locked:true})}
async function guess(){const i=$('#g'),t=room.turn;
  if(!match(i.value,t.word)){buzz([40,30,40]);i.value='';i.classList.remove('shake');void i.offsetWidth;i.classList.add('shake');return}
  const n=Math.max(1,needed());
  await runTransaction(db,async tx=>{const r=(await tx.get(rref())).data();if(r.phase!=='turn'||r.turn.results[uid])return;
    const rank=Object.keys(r.turn.results).length,pts=Math.max(100,Math.round(1000-(Date.now()-r.turn.startedAt)/50-rank*50)),u={[`turn.results.${uid}`]:{pts,rank,t:Date.now()}};
    if(rank+1>=n)u.phase='reveal';tx.update(rref(),u);tx.update(pref(),{score:increment(pts)});if(r.turn.team)tx.update(pref(r.turn.actor),{score:increment(pts)})});buzz([50,40,50,40,150]);SFX.ding();confetti(30)}
const endTurn=()=>runTransaction(db,async tx=>{if((await tx.get(rref())).data().phase==='turn')tx.update(rref(),{phase:'reveal'})}).catch(()=>{});

// ---- screens
const W=`<div class="wheel"><div class="ptr"></div><canvas id="wc" width="600" height="600"></canvas></div>`;
const TM=`<div class="timer"><svg viewBox="0 0 120 120"><circle class="bg" cx="60" cy="60" r="54"/><circle id="ring" class="fg" cx="60" cy="60" r="54" stroke-dasharray="339.3" stroke-dashoffset="0"/></svg><b id="tm"></b></div>`;
function drawWheel(list){const x=$('#wc').getContext('2d'),s=2*Math.PI/list.length,cols=['#ff4d8d','#7c5cff','#18c8b4','#ffb020','#4da3ff'];
  list.forEach((id,i)=>{x.beginPath();x.moveTo(300,300);x.arc(300,300,296,-Math.PI/2+i*s,-Math.PI/2+(i+1)*s);x.fillStyle=cols[i%5];x.fill();x.save();x.translate(300,300);x.rotate(-Math.PI/2+(i+.5)*s);x.fillStyle='#fff';x.font='bold 34px system-ui';x.textAlign='right';x.fillText(wn(id).slice(0,14),270,12);x.restore()})}
function home(){app.innerHTML=`<h1>${APP_NAME}</h1><p class=sub>Charades. But with consequences.</p><input id=nm placeholder="Your name" maxlength=14 value="${esc(localStorage.name||'')}"><button class=mode data-m=charades>🎭 Charades</button><button class=mode data-m=pairs>👯 Charades Pairs</button><button class=mode data-m=fire>🔥 Ring of Fire</button><div class=card><input id=cd placeholder="ROOM CODE" maxlength=4 value="${esc((new URLSearchParams(location.search).get('join')||'').toUpperCase())}" style="text-transform:uppercase;text-align:center"><br><br><button class=alt id=jn>Join room</button></div><button class=alt id=hg>📖 Ring of Fire rules</button>`;
  const nm=()=>{const v=$('#nm').value.trim();if(!v)return toast('Enter your name');localStorage.name=v;return v};
  document.querySelectorAll('.mode').forEach(b=>b.onclick=()=>{const n=nm();n&&create(n,b.dataset.m)});on('#hg','click',showGuide);on('#jn','click',()=>{const n=nm();n&&join(n,$('#cd').value)})}
const S={};
S.lobby=()=>{if(room.mode==='fire')return S.fl();const h=isHost();app.innerHTML=`<h1>${room.mode==='pairs'?'👯 Pairs':'🎭 '+APP_NAME}</h1><p class=sub>Room code</p><div class=code>${code}</div><div id=qr class=qr></div><p class=sub>Scan with your camera to join</p><div id=plist class=chips></div>`+(h?`<div class=card><label>Rounds <select id=rounds>${[1,2,3,4,5,6,8,10].map(n=>`<option>${n}</option>`).join('')}</select></label><label>Guess time (seconds) <select id=secs>${[30,45,60,90,120].map(n=>`<option>${n}</option>`).join('')}</select></label><label>Words <select id=cat><option value=mix>Packs (mix and match)</option><option value=custom>Custom (players write them)</option><option value=paste>Paste my own list</option></select></label><div id=packs class=chips>${Object.entries(DATASETS).map(([k,v])=>`<label class=pk><input type=checkbox value=${k}> ${v.label}</label>`).join('')}</div><textarea id=pl placeholder="One word per line" rows=5></textarea></div><button id=go>Start game</button>`:`<div id=cfg class=card></div><p class=sub>Waiting for host…</p>`);
  if(h){const c=room.config;$('#rounds').value=c.rounds;$('#secs').value=c.secs;$('#cat').value=c.cat;document.querySelectorAll('#packs input').forEach(i=>i.checked=(c.packs||[]).includes(i.value));$('#pl').value=(c.list||[]).join('\n');$('#packs').style.display=c.cat==='mix'?'':'none';$('#pl').style.display=c.cat==='paste'?'':'none';['rounds','secs','cat','packs','pl'].forEach(i=>on('#'+i,'change',cfgSave));on('#go','click',start)}showQR()};
S.custom=()=>{const m=me(),n=room.config.rounds+1,h=isHost();
  if(m.locked){app.innerHTML=`<h1>Locked in ✓</h1><p class=sub>Waiting for everyone…</p><div id=plist class=chips></div><button class=alt id=ed>Edit my words</button>`+(h?`<button id=bg>Begin game</button>`:'');on('#ed','click',()=>updateDoc(pref(),{locked:false}));on('#bg','click',beginCustom)}
  else{app.innerHTML=`<h1>Your words</h1><p class=sub>Write ${n} people/things for others to act out. Keep them secret!</p>`+Array.from({length:n},(_,i)=>`<div class=ent><input class=w placeholder="Word ${i+1}" value="${esc(m.entries[i]?.t||'')}"><select class=k><option>Person</option><option ${m.entries[i]?.k==='Object'?'selected':''}>Object</option></select></div>`).join('')+`<button id=lk>Lock in</button>`;on('#lk','click',lock)}};
S.wheel=()=>{app.innerHTML=`<h1>Round ${room.round}/${room.config.rounds}</h1><p class=sub>${room.wheel.length} left on the wheel</p>${W}`+(isHost()?`<button id=sp>SPIN</button>`:`<p class=sub>Host spins…</p>`);drawWheel(room.wheel);on('#sp','click',spin)};
S.spinning=()=>{const l=room.spin.list,i=l.indexOf(room.spin.pick);app.innerHTML=`<h1>Round ${room.round}/${room.config.rounds}</h1>${W}<h2 id=wn></h2>`;drawWheel(l);buzz(30);[150,320,520,760,1050,1400,1850,2400,3000].forEach(ms=>setTimeout(()=>{buzz(15);SFX.clack()},ms));const c=$('#wc');
  requestAnimationFrame(()=>requestAnimationFrame(()=>c.style.transform=`rotate(${1800-(i+.5)*360/l.length}deg)`));const pk=room.spin.pick,mine=(room.teams?.[pk]||[pk]).includes(uid);setTimeout(()=>{const e=$('#wn');if(e)e.textContent='🎯 '+wn(pk);buzz(mine?[300,100,300,100,300]:150);if(mine)confetti(40)},3500)};
S.turn=()=>{const t=room.turn;
  if(t.actor===uid)app.innerHTML=`<div class="card word"><small>ACT IT OUT — no talking!</small><h1>${esc(t.word)}</h1><span class=tag>${esc(t.hint)}</span></div>${TM}<p id=cnt></p><p class=rules>🤫 No words · No sounds · No spelling in the air</p>`;
  else if(t.team&&!t.team.includes(uid))app.innerHTML=`<p>👀 ${name(t.actor)} is acting for their team</p><div><span class=tag>${esc(t.hint)}</span></div>${TM}<p id=cnt></p>`;else if(t.results[uid])app.innerHTML=`<h1 class=good>✅ Correct! +${t.results[uid].pts}</h1>${TM}<p id=cnt></p>`;
  else{app.innerHTML=`<p>${name(t.actor)} is acting!</p><div><span class=tag>${esc(t.hint)}</span></div>${TM}<p id=cnt></p><input id=g placeholder="Type your guess" autocomplete=off autocapitalize=off autocorrect=off><button id=gb>Guess</button><p class=rules>🤫 No words · No sounds</p>`;on('#gb','click',guess);on('#g','keydown',e=>e.key==='Enter'&&guess());$('#g').focus()}};
S.reveal=()=>{if(gs(uid)&&!room.turn.results[uid])buzz([120,60,120,60,300]);SFX.drink();const t=room.turn,rs=Object.entries(t.results).sort((a,b)=>b[1].pts-a[1].pts),miss=players.filter(p=>gs(p.id)&&!t.results[p.id]);
  app.innerHTML=(rs.length?'':`<div class=card><b class=bad>🍺 Nobody got it! ${name(t.actor)} takes a shot</b></div>`)+`<p class=sub>${name(t.actor)} was acting</p><div class="card word"><h1>${esc(t.word)}</h1></div>`+(rs.length?`<div class=card><b class=good>Got it</b>${rs.map(([id,r])=>`<div class=row><span>${name(id)}</span><span>+${r.pts}</span></div>`).join('')}</div>`:'')+(miss.length?`<div class=card><b class=bad>🍺 Drink!</b>${miss.map(p=>`<div class=row><span>${esc(p.name)}</span><span>🍺</span></div>`).join('')}</div>`:'<p>Everyone got it! 🎉</p>')+(isHost()?`<button id=nx>Continue</button>`:`<p class=sub>Waiting for host…</p>`);on('#nx','click',next)};
S.final=()=>{const s=[...players].sort((a,b)=>b.score-a.score),k=Math.max(1,Math.round(s.length/4)),cut=s[s.length-k].score,bot=s.filter(p=>p.score<=cut&&cut<s[0].score).map(p=>p.id);
  app.innerHTML=`<h1>🏆 ${esc(s[0].name)} wins!</h1><div class=card>${s.map((p,i)=>`<div class=row><span>${['🥇','🥈','🥉'][i]||(i+1)+'.'} ${esc(p.name)}</span><span>${p.score}${bot.includes(p.id)?' 🥃':''}</span></div>`).join('')}</div><div class=card><b class=bad>🥃 Take a shot:</b> ${bot.map(name).join(', ')||'nobody, perfect tie!'}</div>`+(isHost()?`<button id=ag>New game</button>`:'');on('#ag','click',again);confetti(80);buzz([200,100,200,100,400]);SFX.win()};

function showGuide(){const g=document.createElement('div');g.id='guide';g.innerHTML=`<div class=gbox><h1>📖 Ring of Fire</h1><p class=sub>Take turns drawing a card. Every card has a rule. The 4th King ends the game.</p>${RL.map(r=>`<div class=row><b>${r[0]}</b><span><b>${r[1]}</b><br><small>${r[2]}</small></span></div>`).join('')}<br><button id=gx>Close</button></div>`;document.body.append(g);g.querySelector('#gx').onclick=()=>g.remove()}
function startFire(){if(players.length<2)return toast('Need 2+ players');const rk=RL.map(r=>r[0]),d=rk.flatMap(r=>['♠','♥','♦','♣'].map(x=>r+x));for(let i=d.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[d[i],d[j]]=[d[j],d[i]]}updateDoc(rref(),{phase:'fire',fire:{deck:d,i:0,turn:0,kings:0,card:null,by:null,over:false,order:players.map(p=>p.id)}})}
const draw=()=>runTransaction(db,async tx=>{const r=(await tx.get(rref())).data(),f=r.fire;if(f.over||(f.order[f.turn%f.order.length]!==uid&&r.hostId!==uid))return;const c=f.deck[f.i],k=c.slice(0,-1)==='K'?f.kings+1:f.kings;tx.update(rref(),{'fire.card':c,'fire.i':f.i+1,'fire.turn':f.turn+1,'fire.kings':k,'fire.by':f.order[f.turn%f.order.length],'fire.over':k>=4})}).catch(()=>{});
S.fl=()=>{const h=isHost();app.innerHTML=`<h1>🔥 Ring of Fire</h1><p class=sub>Room code</p><div class=code>${code}</div><div id=qr class=qr></div><p class=sub>Scan with your camera to join</p><div id=plist class=chips></div>`+(h?`<button id=go>Start game</button>`:`<p class=sub>Waiting for host…</p>`)+`<button class=alt id=gd>📖 Rules guide</button>`;on('#go','click',startFire);on('#gd','click',showGuide);showQR()};
S.fire=()=>{const f=room.fire,cur=f.order[f.turn%f.order.length],my=cur===uid,c=f.card,k=c&&c.slice(0,-1);if(c)buzz(60);if(f.over){buzz([200,100,400]);SFX.drink()}else if(my)buzz(30);
  app.innerHTML=`<p class=sub>Card ${f.i} of 52 · 👑 ${f.kings}/4 kings</p>`+(c?`<div class="card word"><div class="pcard ${'♥♦'.includes(c.slice(-1))?'red':''}">${esc(c)}</div><h2>${RULES[k][0]}</h2><p>${RULES[k][1]}</p></div>`:`<div class=card><p>Ready? The first draw starts the game.</p></div>`)+(f.over?`<h2 class=bad>💀 ${name(f.by)} drew the 4th King. Drink the King's cup!</h2>`+(isHost()?`<button id=ag>Back to lobby</button>`:''):`<p>${my?'🔥 Your turn!':name(cur)+"'s turn"}</p>`+(my?`<button id=dr>Draw a card</button>`:isHost()?`<button class=alt id=dr>Draw for ${name(cur)}</button>`:''))+`<button class=alt id=gd>📖 Rules guide</button>`;on('#dr','click',draw);on('#gd','click',showGuide);on('#ag','click',again)};
function render(){if(!room||!players.length||!me())return;const t=room.turn,key=[room.phase,room.round,room.spin?.at,t?.startedAt,me().locked,t?.results?.[uid]?1:0,room.fire?.i,room.fire?.over].join();if(room.phase==='turn'&&t.startedAt!==buzzed){buzzed=t.startedAt;lastSec=-1;buzz(t.actor===uid?[250,80,250]:120);SFX.start()}if(key!==lastKey){lastKey=key;S[room.phase]()}tick()}
function tick(){if(!room)return;const now=Date.now(),t=room.turn,c=room.config;
  if(room.hostId!==uid&&!hoBusy){const h=players.find(p=>p.id===room.hostId);if(!h||!alive(h)){const nx=players.find(alive);if(nx&&nx.id===uid){hoBusy=1;runTransaction(db,async tx=>{const r=(await tx.get(rref())).data(),hs=(await tx.get(pref(r.hostId))).data();if(hs&&Date.now()-(hs.seen||hs.joinedAt)<15000)return;tx.update(rref(),{hostId:uid})}).catch(()=>{}).finally(()=>hoBusy=0)}}}
  const pl=$('#plist');if(pl)pl.innerHTML=players.map(p=>`<span style="opacity:${alive(p)?1:.4}"><i class=av style="background:hsl(${hue(p.id)} 70% 55%)">${esc(p.name[0]||'?').toUpperCase()}</i>${esc(p.name)}${room.phase==='custom'&&p.locked?' ✓':''}${p.id===room.hostId?' 👑':''}</span>`).join('');
  const cf=$('#cfg');if(cf)cf.textContent=`${c.rounds} rounds · ${c.secs}s guesses · ${c.cat==='custom'?'Custom words':c.cat==='paste'?'Own list':(c.packs||[c.cat]).map(k=>DATASETS[k]?.label).join(' + ')}`;
  const bg=$('#bg');if(bg)bg.disabled=!players.every(p=>p.locked);
  if(room.phase==='turn'&&t){const left=Math.max(0,t.endsAt-now);if($('#tm'))$('#tm').textContent=Math.ceil(left/1000);if($('#ring'))$('#ring').setAttribute('stroke-dashoffset',339.3*(1-left/(c.secs*1000)));
    const sec=Math.ceil(left/1000);$('.timer')?.classList.toggle('urgent',sec<=5&&sec>0);if(sec>0&&sec<=5&&sec!==lastSec){lastSec=sec;buzz(40);SFX.tick()}if(!left&&lastSec!==0){lastSec=0;buzz(300);SFX.end()}const k=$('#cnt');if(k)k.textContent=`${Object.keys(t.results).length} of ${needed()} guessed`;if((!left||(needed()>0&&Object.keys(t.results).length>=needed()))&&!busy){busy=1;endTurn().finally(()=>busy=0)}}
  if(room.phase==='spinning'&&isHost()&&now>room.spin.at+3800&&!busy){busy=1;beginTurn().finally(()=>busy=0)}}
document.addEventListener('click',e=>{if(e.target.closest('button'))buzz(10)});const wl=()=>navigator.wakeLock?.request('screen').catch(()=>{});document.addEventListener('visibilitychange',()=>document.visibilityState==='visible'&&wl());wl();setInterval(()=>{if(code&&room&&document.visibilityState==='visible')updateDoc(pref(),{seen:Date.now()}).catch(()=>{})},5000);
const mb=document.createElement('button');mb.id='mute';mb.textContent=muted?'🔇':'🔊';mb.onclick=()=>{muted=!muted;localStorage.mute=muted?'1':'0';mb.textContent=muted?'🔇':'🔊'};document.body.append(mb);
setInterval(tick,250);

signInAnonymously(auth).then(u=>{uid=u.user.uid;const jp=(new URLSearchParams(location.search).get('join')||'').toUpperCase();if(jp&&jp!==localStorage.code){delete localStorage.code;home();if(localStorage.name){join(localStorage.name,jp);history.replaceState(null,'',location.pathname)}return}if(!localStorage.code)return home();code=localStorage.code;getDoc(pref()).then(s=>s.exists()?enter(code):leave())}).catch(e=>{app.textContent='Firebase error: '+e.message});
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js');
