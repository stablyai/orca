// Stand-in server: on each go-<phase> file, asks as itself and as a detached child of a detached child.
const fs = require('node:fs'), net = require('node:net'), { spawn, spawnSync } = require('node:child_process')
const [out, probe, lan] = process.argv.slice(-3)
const lanTry = () => new Promise((r) => {
  const s = net.connect({ host: lan.split(':')[0], port: Number(lan.split(':')[1]) })
  const end = (v) => { s.destroy(); r(v) }
  s.setTimeout(5000, () => end('timeout')); s.on('connect', () => end('connected')); s.on('error', (e) => end(e.code))
})
const read = (p) => { try { return fs.statSync(p).isDirectory() ? 'ok ' + fs.readdirSync(p).length : 'ok ' + fs.readFileSync(p).length } catch (e) { return e.code } }
const home = process.env.HOME
const files = [`${home}/Library/Application Support/com.apple.TCC/TCC.db`, `${home}/Library/Safari`, `${home}/Library/Mail`]
fs.writeFileSync(`${out}/pid`, String(process.pid))
const shell = spawn('/bin/sh', ['-c', `while :; do for p in "$1"/go-*; do n=\${p##*/go-}; [ -e "$p" ] && [ ! -e "$1/shell-$n.json" ] && { "$2" $PPID > "$1/shell-$n.tmp"; mv "$1/shell-$n.tmp" "$1/shell-$n.json"; head -c 1 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" >/dev/null 2>"$1/shell-read-$n" && echo ok > "$1/shell-read-$n"; }; done; sleep 0.5; done`, 'loop', out, probe], { detached: true, stdio: 'ignore' })
shell.unref()
const done = new Set()
setInterval(async () => {
  for (const f of fs.readdirSync(out)) {
    const n = f.startsWith('go-') && f.slice(3)
    if (!n || done.has(n)) continue
    done.add(n)
    if (n === 'stop') { process.kill(-shell.pid); process.exit(0) }
    const reads = Object.fromEntries(files.map((p) => [p.replace(home, '~'), read(p)]))
    const asked = spawnSync(probe, [String(process.pid)], { encoding: 'utf8' })
    fs.writeFileSync(`${out}/server-${n}.json.tmp`, JSON.stringify({ reads, lan: await lanTry(), ppid: process.ppid, runtime: process.versions.bun ? 'bun ' + process.versions.bun : 'node ' + process.version, probe: asked.stdout ? JSON.parse(asked.stdout) : asked.stderr }))
    fs.renameSync(`${out}/server-${n}.json.tmp`, `${out}/server-${n}.json`)
  }
}, 300)
