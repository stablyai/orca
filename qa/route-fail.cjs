// The trace, and on request only the file look of Orca's Windows-Git routing check fails or hangs. The request is a file, so that it can begin after the start
require('./trace-wsl.cjs')
const fs = require('node:fs'), { syncBuiltinESMExports } = require('node:module'), p = fs.promises, real = p.stat, want = process.env.QA_ROUTE, read = fs.readFileSync, append = fs.appendFileSync
const g = function (x, ...a) {
  if (want && typeof x === 'string' && /[\\/]\.git$/i.test(x)) {
    let mode = ''; try { mode = read(want, 'utf8').trim() } catch {}
    if (mode && new Error().stack.includes('probeWslLinkedWorktreeGitRoute')) { append(want + '.log', `${Date.now()} ${mode} ${x}\n`); if (mode === 'error') return Promise.reject(Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' })); return new Promise((r) => setTimeout(r, 8000)).then(() => real.call(p, x, ...a)) }
  }
  return real.call(p, x, ...a)
}
p.stat = g; syncBuiltinESMExports()
