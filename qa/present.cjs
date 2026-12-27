// Loaded by Electron before the app: the user counts as there from the first second, as `presence` in released.mjs does later
const i = process.argv.indexOf('-r'); if (i > 0) process.argv.splice(i, 2)
const { app, powerMonitor } = require('electron')
app.on('browser-window-created', (_e, w) => { w.isVisible = () => true })
const set = () => { powerMonitor.getSystemIdleTime = () => 0 }; try { set() } catch {} app.whenReady().then(set)
