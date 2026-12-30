// Does a shell that Orca opens in a distro ever say "ready" and then not answer its first command? The script text is Orca's own, read from its source; no Orca runs
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { verdict } from './mv.mjs'
import * as N from './no-node.mjs'
const { log, sleep } = q, { D, J, root } = N, iso = (x) => new Date(x).toISOString().slice(11, 23), pc = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null }
function loopScript() { const s = readFileSync(join(q.root, 'src/main/wsl/execution/wsl-command-loop.ts'), 'utf8'), m = s.match(/WSL_COMMAND_LOOP_SCRIPT = (\[[\s\S]*?\]\.join\('\\n'\))/); if (!m) throw new Error('SETUP: loop script not found'); return new Function('return ' + m[1])() }
const ENV = { WSL_UTF8: '1', ...Object.fromEntries(['SystemRoot', 'SystemDrive', 'PATH', 'Path', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'USERNAME', 'ProgramFiles', 'ProgramData'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])) }
const COMMAND = `printf %s "$HOME"; uname -m; mkdir -p "$HOME/.qa-loop" && ls -A "$HOME" | wc -l`, SILENT = 30000, LATE = 120000
/** one shell: open, wait for ready, send three commands at once after each other, end */
function open(script, n) {
  const marker = `__ORCA_WSL_EXEC_${randomUUID().replaceAll('-', '')}__`, t0 = Date.now(), r = { n, t0, marker, ready: null, answers: [], sent: null, code: undefined }
  const c = spawn('wsl.exe', ['-d', D, '--exec', 'sh', '-c', script, 'orca-wsl-exec-loop', marker], { windowsHide: true, env: ENV }); r.pid = c.pid
  const send = () => { r.sent = Date.now(); c.stdin.write(Buffer.from(COMMAND, 'utf8').toString('base64') + '\n') }
  let buf = '', raw = '', wake = () => {}; const changed = (ms) => new Promise((ok) => { const t = setTimeout(ok, ms); wake = () => { clearTimeout(t); ok() } })
  c.stdin.on('error', () => {}); c.stderr.on('data', (d) => { r.err = ((r.err ?? '') + d).slice(0, 300) }); c.on('error', (e) => { r.err = String(e); r.code ??= 'spawn'; wake() }); c.on('exit', (code) => { r.code = code; r.ended = Date.now(); wake() })
  c.stdout.setEncoding('utf8').on('data', (d) => { raw = (raw + d).slice(-600); buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); if (l === marker + ' R') { r.ready = Date.now() - t0; send() } else if (l.startsWith(marker + ' X ')) { r.answers.push(Date.now() - r.sent); if (r.answers.length < 3) send() } wake() } })
  return (async () => {
    while (r.ready === null && r.code === undefined && Date.now() - t0 < LATE) await changed(1000)
    let looked = false
    while (r.ready !== null && r.answers.length < 3 && r.code === undefined) {
      const quiet = Date.now() - r.sent
      if (quiet > SILENT && !looked) { looked = true; r.silent = r.answers.length + 1; r.look = guestLook(marker); log(`SILENT shell ${n} (wsl.exe ${r.pid}, opened ${iso(t0)}), ready after ${r.ready} ms, command ${r.silent} without an answer for ${quiet} ms; output so far ${J(raw.replaceAll(marker, 'M'))}\n${r.look}`) }
      if (quiet > LATE && !r.nudged) { r.nudged = true; c.stdin.write(Buffer.from('echo nudge', 'utf8').toString('base64') + '\n'); log(`shell ${n}: still nothing after ${quiet} ms, a second line is sent`) }
      if (quiet > LATE + 20000) { log(`shell ${n}: nothing after the second line either\n${guestLook(marker)}`); break }
      await changed(1000)
    }
    if (looked && r.answers.length >= r.silent) log(`shell ${n}: command ${r.silent} was answered after ${r.answers[r.silent - 1]} ms${r.nudged ? ' (after the second line)' : ''}`)
    const e0 = Date.now(); c.stdin.end(); while (r.code === undefined && Date.now() - e0 < 15000) await changed(1000); if (r.code === undefined) { r.stuck = true; c.kill() } return r
  })()
}
const guestLook = (m) => root(`for p in $(pgrep -f ${m}); do echo "pid $p $(tr '\\0' ' ' < /proc/$p/cmdline | tr '\\n' ' ' | cut -c1-60)"; grep -E 'State|PPid' /proc/$p/status | tr '\\n' ' '; echo "wchan $(cat /proc/$p/wchan 2>/dev/null)"; ls -l /proc/$p/fd 2>/dev/null | awk '{print $9,$10,$11}' | tr '\\n' ';'; echo; done; uptime`)
const load = (on) => on ? root(`cat > /tmp/qa-load <<'X'
#!/bin/bash
for i in $(seq $(( $(nproc) * 2 ))); do (while :; do :; done) & done
for i in 1 2 3; do (while :; do dd if=/dev/zero of=/var/tmp/qa-load-$i bs=1M count=200 conv=fsync status=none; done) & done
for i in 1 2; do (while :; do tar -C /usr -cf - share 2>/dev/null | cat > /dev/null; echo 3 > /proc/sys/vm/drop_caches; done) & done
wait
X
chmod +x /tmp/qa-load; setsid nohup /tmp/qa-load >/dev/null 2>&1 & sleep 8; uptime; nproc`) : root(`pkill -f /tmp/qa-load; rm -f /var/tmp/qa-load-*; sleep 2; uptime`)
async function phase(name, script, count, wide, ms) {
  const t0 = Date.now(), all = []; let next = 0, running = 0; log(`##### ${name}: up to ${count} opens, ${wide} at a time`)
  await Promise.all(Array.from({ length: wide }, async () => { while (next < count && Date.now() - t0 < ms) { const n = ++next; running++; const r = await open(script, n).catch((e) => ({ n, answers: [], err: String(e) })); running--; all.push(r); if (all.length % 50 === 0) log(`${name}: ${all.length} done after ${Math.round((Date.now() - t0) / 1000)} s`) } }))
  const ready = all.filter((r) => r.ready !== null && r.ready !== undefined), first = ready.filter((r) => r.answers.length).map((r) => r.answers[0]), later = ready.flatMap((r) => r.answers.slice(1)), silent = all.filter((r) => r.silent), s = { opens: all.length, ready: ready.length, notReadyIn15s: all.filter((r) => !(r.ready <= 15000) || r.ready === null).length, readyMs: [0.5, 0.95, 1].map((p) => pc(ready.map((r) => r.ready), p)), firstAnswerMs: [0.5, 0.95, 1].map((p) => pc(first, p)), laterAnswerMs: [0.5, 0.95, 1].map((p) => pc(later, p)), silentFor30s: silent.map((r) => [r.n, 'command ' + r.silent, r.answers[r.silent - 1] ?? 'never']), endedEarly: all.filter((r) => r.answers.length < 3 && r.code !== undefined && !r.silent).map((r) => [r.n, r.code, r.err]).slice(0, 8), didNotEnd: all.filter((r) => r.stuck).length }
  log(`SUMMARY ${name} ${J(s, 3000)}`); verdict(`${name}: every shell that said ready answered its first command within 30 s`, ready.length >= Math.min(100, count) ? !silent.some((r) => r.silent === 1) : null, { opens: all.length, silent: silent.length }); return s
}
export async function run() {
  app(); q.hold(D); log(root('uname -r; nproc; free -m | sed -n 2p; ls -l /bin/sh')); log(q.wsl('--version').slice(0, 300)); const script = loopScript(); log('script ' + script.length + ' characters')
  await phase('idle, one at a time', script, 100, 1, 300000); log('LOAD ' + load(true)); await sleep(3000)
  await phase('load, one at a time', script, 300, 1, 900000); await phase('load, four at a time', script, 600, 4, 900000); await phase('load, eight at a time', script, 600, 8, 900000); log('LOAD off ' + load(false)); await phase('idle again, four at a time', script, 200, 4, 300000)
}
