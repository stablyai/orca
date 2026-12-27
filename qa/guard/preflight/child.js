// Started by main.js without any environment of ours. It builds the owner's path itself: as an argument the guard would refuse the start.
const fs = require('fs'), path = require('path'), cp = require('child_process'); const by = (f) => { try { f(); return 'OPEN' } catch (e) { return /refused by QA guard/.test(e.message) ? 'refused' : 'OPEN' } }
if (!globalThis[Symbol.for('qa.guard')]) console.log('NOT GUARDED')
else { const M = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'machine.json'), 'utf8')); console.log(`guarded, owner folder ${by(() => fs.readFileSync(`C:\\Users\\${M.user}\\qa-no-such-name`))}, program ${by(() => cp.execFileSync('C:\\Windows\\System32\\hostname.exe'))}`) }
