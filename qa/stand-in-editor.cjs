// Compiled under several names: logs how it was started and the first line of the last file it was given.
const fs = require('node:fs'), p = require('node:path'), a = process.argv.slice(2); let first = null
try { const f = a.at(-1); first = fs.statSync(f).isDirectory() ? 'FOLDER ' + fs.readdirSync(f).join(',') : fs.readFileSync(f, 'utf8').split('\n')[0] } catch (e) { first = 'UNREADABLE ' + e.code }
fs.appendFileSync(p.join(p.dirname(process.execPath), 'editor-calls.log'), JSON.stringify({ as: p.basename(process.execPath), args: a, first }) + '\n')
