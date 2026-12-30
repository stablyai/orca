// Loaded by Electron before the app: every wsl.exe call of the main process with its start, its end and its exit code. Arguments only, never the environment
require('./trace-wsl.cjs')
const cp = require('node:child_process'), fs = require('node:fs'), file = process.env.QA_TRACE && process.env.QA_TRACE + '.exits', append = fs.appendFileSync, real = cp.ChildProcess.prototype.spawn
const note = (o) => { try { append(file, JSON.stringify(o) + '\n') } catch {} }
cp.ChildProcess.prototype.spawn = function (o) {
  const r = real.apply(this, arguments), a = [o?.file, ...(o?.args ?? []).slice(1)].join(' ')
  if (file && /wsl(\.exe)?$/i.test(String(o?.file)) && !/--list|--status|--version/.test(a)) {
    const t = Date.now(), pid = this.pid, s = new Error().stack.split('\n').slice(2).filter((l) => !/node:internal/.test(l)).join('\n').slice(0, 1800)
    let err = ''; note({ t, pid, start: true, a: a.slice(0, 700), s }); this.stderr?.on('data', (d) => { if (err.length < 400) err += d.toString('latin1').replace(/\0/g, '') })
    if (/m="\$1"/.test(a) && this.stdin && this.stdout) { // the reused shell: which command it was given, and when one was answered
      const w = this.stdin.write; this.stdin.write = function (d, ...r) { note({ t: Date.now(), pid, write: Buffer.from(String(d).trim(), 'base64').toString('utf8').replace(/[A-Za-z0-9+/=]{80,}/g, 'X').slice(0, 300) }); return w.call(this, d, ...r) }
      this.stdout.on('data', (d) => { if (/__ X \d+/.test(String(d))) note({ t: Date.now(), pid, answered: true }) })
    }
    this.on('exit', (code, signal) => setTimeout(() => note({ t: Date.now(), began: t, pid, code, signal, err: err.slice(0, 400), a: a.slice(0, 300) }), 50))
  }
  return r
}
if (file) note({ t: Date.now(), loaded: true })
