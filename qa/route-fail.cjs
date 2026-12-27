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
p.stat = g
// the exit code of `git worktree remove` as Orca gets it, through wsl.exe or from Git for Windows; the output streams are left alone
const cp = require('node:child_process'), trace = process.env.QA_TRACE
for (const k of ['spawn', 'execFile']) {
  const f = cp[k], h = function (...a) { const c = f.apply(this, a), s = [a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' '); if (trace && /worktree['"\s]+remove/.test(s)) c.once('exit', (code, signal) => { try { append(trace, JSON.stringify({ t: Date.now(), k: `EXIT ${code} ${signal ?? ''}`, a: s.slice(-300), s: '' }) + '\n') } catch {} }); return c }
  for (const n of Reflect.ownKeys(f)) if (!(n in h) || typeof n === 'symbol') Object.defineProperty(h, n, Object.getOwnPropertyDescriptor(f, n)); cp[k] = h
}
syncBuiltinESMExports()
