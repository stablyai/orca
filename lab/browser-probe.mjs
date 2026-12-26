// probe: does the server in <slot> drive ORCA_BROWSER_EXECUTABLE? argv: name expect program args... ; env CLI
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const [name, expect, ...cmd] = process.argv.slice(2)
const home = mkdtempSync(join(tmpdir(), 'probe-')), project = join(home, 'project')
mkdirSync(project)
const env = { ...process.env, HOME: home, ORCA_USER_DATA: join(home, 'ud'), ORCA_BROWSER_EXECUTABLE: process.env.BROWSER }
const server = spawn(cmd[0], [...cmd.slice(1), '--json', '--bind', '127.0.0.1', '--port', '0'], { env, cwd: home, detached: true, stdio: ['ignore', 'pipe', 'inherit'] })
let out = ''
await new Promise((ok, no) => {
  server.stdout.on('data', (d) => { out += d; if (/orca_server_ready.*\n/.test(out)) ok() })
  server.on('exit', (c) => no(new Error('server exit ' + c))); setTimeout(() => no(new Error('no ready')), 60000).unref()
})
const code = /orca:\/\/pair[^"\\\s]*/.exec(out)?.[0]
if (!code) { console.log(out); throw new Error('no pairing code') }
const cli = (...a) => {
  const r = spawnSync(process.execPath, [process.env.CLI, '--pairing-code', code, ...a, '--json'], { encoding: 'utf8', timeout: 90000, cwd: project, env: { ...env, ELECTRON_RUN_AS_NODE: '1', ORCA_USER_DATA_PATH: join(home, 'client') } })
  console.log(`[${name}] ${a.slice(0, 3).join(' ')} -> ${r.status} ${(r.stdout + r.stderr).trim().slice(0, 900)}`); return r
}
cli('repo', 'add', '--path', project, '--kind', 'folder')
const wt = ['--worktree', 'path:' + project]
cli('browser', 'tab', 'create', '--url', 'data:text/html,<title>probe</title>', ...wt)
const r = cli('browser', 'eval', '--expression', 'document.title + 6 * 7', ...wt)
const works = r.status === 0 && r.stdout.includes('probe42')
console.log(`RESULT ${name}: browser ${works ? 'WORKS' : 'DOES NOT WORK'} (expected ${expect})`)
try { process.kill(-server.pid, 'SIGTERM') } catch {}
await new Promise((r) => setTimeout(r, 4000)); try { process.kill(-server.pid, 'SIGKILL') } catch {}
process.exit(works === (expect === 'works') ? 0 : 1)
