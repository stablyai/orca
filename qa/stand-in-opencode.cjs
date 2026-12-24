// Compiled to opencode.exe: logs how it was called and lists one made-up model.
const p = require('node:path')
require('node:fs').appendFileSync(p.join(p.dirname(process.execPath), 'opencode.log'), `${new Date().toISOString()} cwd=${process.cwd()} args=${process.argv.slice(2).join(' ')}\n`)
if (process.argv.includes('models')) console.log('fake/one')
else console.log('2.1.0')
