# Charades Shots (PWA)
1. Firebase console: create project → add Web app → paste config into `firebase-config.js`. Set `APP_NAME` there.
2. Build > Authentication > Sign-in method: enable **Anonymous**. Add your `<user>.github.io` domain under Authentication > Settings > Authorized domains.
3. Build > Firestore: create database, paste `firestore.rules` into Rules, publish.
4. Push this folder to GitHub, enable Pages (root). Open on phones, "Add to Home Screen".
Local test: `npx serve .` (needs https or localhost for the service worker).
Notes: the current word is in the turn doc (casual-cheat only; fine for friends). Turn timers use device clocks. Bump `C` in sw.js when you ship updates.
