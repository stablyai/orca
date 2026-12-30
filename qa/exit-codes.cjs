// Loaded by Electron before the app: every wsl.exe call of the main process with its start, its end and its exit code. Arguments only, never the environment
require('./trace-wsl.cjs')
const cp = require('node:child_process'), fs = require('node:fs'), file = process.env.QA_TRACE && process.env.QA_TRACE + '.exits', append = fs.appendFileSync, real = cp.ChildProcess.prototype.spawn
const note = (o) => { try { append(file, JSON.stringify(o) + '\n') } catch {} }
cp.ChildProcess.prototype.spawn = function (o) {
  // the shell in the distro stops itself after it took the lock and before it answers
  const cut = (x) => { if (!process.env.QA_CUT || !/if mkdir '?[^ ]*\.store-lock/.test(x) || !x.includes('.holder') || !fs.existsSync(file + '.arm')) return null; const y = x.replace(/echo OK;/, () => 'kill -STOP $$; echo OK;'); if (y === x) return null; try { fs.unlinkSync(file + '.arm') } catch {} note({ t: Date.now(), pid: 0, cut: x.slice(0, 900) }); return y }
  // this one command fails, each time, while the distro runs on
  const spoil = (x) => { if (!process.env.QA_SPOIL || !x.includes(process.env.QA_SPOIL) || !fs.existsSync(file + '.arm')) return null; note({ t: Date.now(), pid: 0, cut: x.slice(0, 600) }); return `(${'echo qa-failed >&2; exit 7'})` }
  if (file && process.env.QA_CUT && /wsl(\.exe)?$/i.test(String(o?.file))) { const i = (o.args ?? []).findIndex((x) => /\.store-lock/.test(x)), y = i > 0 ? cut(o.args[i]) : null; if (y) o.args[i] = y }
  if (file && process.env.QA_SPOIL && /wsl(\.exe)?$/i.test(String(o?.file))) { const i = (o.args ?? []).findIndex((x) => String(x).includes(process.env.QA_SPOIL)), y = i > 0 ? spoil(String(o.args[i])) : null; if (y) o.args[i] = y }
  const r = real.apply(this, arguments), a = [o?.file, ...(o?.args ?? []).slice(1)].join(' ')
  if (file && /wsl(\.exe)?$/i.test(String(o?.file)) && !/--list|--status|--version/.test(a)) {
    const t = Date.now(), pid = this.pid, s = new Error().stack.split('\n').slice(2).filter((l) => !/node:internal/.test(l)).join('\n').slice(0, 1800)
    let err = ''; note({ t, pid, start: true, a: a.slice(0, 700), s }); this.stderr?.on('data', (d) => { if (err.length < 400) err += d.toString('latin1').replace(/\0/g, '') })
    if (/m="\$1"/.test(a) && this.stdin && this.stdout) { // the reused shell: which command it was given, and when one was answered
      const w = this.stdin.write, mark = /__ORCA_WSL_EXEC_\w+/.exec(a)?.[0]; this.stdin.write = function (d, ...r) { const swapped = cut(Buffer.from(String(d).trim(), 'base64').toString('utf8')) ?? spoil(Buffer.from(String(d).trim(), 'base64').toString('utf8')); if (swapped) return w.call(this, Buffer.from(swapped, 'utf8').toString('base64') + '\n', ...r); const full = Buffer.from(String(d).trim(), 'base64').toString('utf8'), want = process.env.QA_HOLD && full.includes(process.env.QA_HOLD) && fs.existsSync(file + '.arm'); if (want) { try { fs.unlinkSync(file + '.arm') } catch {} note({ t: Date.now(), pid, hold: mark, what: full.replace(/[A-Za-z0-9+/=]{80,}/g, 'X').slice(0, 600) }); setTimeout(() => w.call(this, d, ...r), 2500); return true } note({ t: Date.now(), pid, write: Buffer.from(String(d).trim(), 'base64').toString('utf8').replace(/[A-Za-z0-9+/=]{80,}/g, 'X').slice(0, 300) }); return w.call(this, d, ...r) }
      this.stdout.on('data', (d) => { if (/__ X \d+/.test(String(d))) note({ t: Date.now(), pid, answered: true }) })
    }
    this.on('exit', (code, signal) => setTimeout(() => note({ t: Date.now(), began: t, pid, code, signal, err: err.slice(0, 400), a: a.slice(0, 300) }), 50))
  }
  return r
}
if (file) note({ t: Date.now(), loaded: true })
