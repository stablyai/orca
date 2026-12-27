// Stand-in server: on go-live and go-dead asks macOS (read only) and connects to one address, itself and through a detached child.
const fs = require('node:fs'),
  net = require('node:net'),
  { spawn, spawnSync } = require('node:child_process')
const [out, host, port, probe] = process.argv.slice(-4)
const lan = () =>
  new Promise((done) => {
    const s = net.connect({ host, port: Number(port) }),
      end = (v) => {
        s.destroy()
        done(v)
      }
    s.setTimeout(5000, () => end('timeout'))
    s.on('connect', () => end('connected'))
    s.on('error', (e) => end(e.code))
  })
const put = (name, text) => {
  fs.writeFileSync(`${out}/${name}.tmp`, text)
  fs.renameSync(`${out}/${name}.tmp`, `${out}/${name}`)
}
put('pid', String(process.pid))
const shell = spawn(
  '/bin/sh',
  [
    '-c',
    'for n in live dead; do while [ ! -e "$1/go-$n" ]; do sleep 0.3; done; "$4" $PPID > "$1/shell-ask-$n" 2>&1; if nc -z -G 5 "$2" "$3" 2>/dev/null; then echo connected; else echo failed; fi > "$1/shell-$n"; done',
    'x',
    out,
    host,
    port,
    probe
  ],
  { detached: true, stdio: 'ignore' }
)
shell.unref()
const seen = new Set()
setInterval(async () => {
  for (const n of ['live', 'dead']) {
    if (!seen.has(n) && fs.existsSync(`${out}/go-${n}`)) {
      seen.add(n)
      put(`ask-${n}`, spawnSync(probe, [String(process.pid)], { encoding: 'utf8' }).stdout)
      put(`server-${n}`, await lan())
    }
  }
  if (fs.existsSync(`${out}/go-stop`)) {
    process.exit(0)
  }
}, 300)
setTimeout(() => {
  try {
    process.kill(-shell.pid)
  } catch {}
  process.exit(0)
}, 300000)
