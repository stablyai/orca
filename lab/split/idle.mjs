// LAB ONLY. node idle.mjs <rounds> <name>=<folder with orcad>...   private memory of Bun servers 60 s after start, no client.
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { usage } from './work.mjs'
const [rounds, ...list] = process.argv.slice(2),
  arms = list.map((x) => x.split('=')),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
for (const [v, d] of arms) {
  console.log(v, 'program MB', (statSync(join(d, 'orcad')).size / 1e6).toFixed(1))
}
for (let r = 0; r < +rounds; r++) {
  for (const [v, d] of r % 2 ? arms.toReversed() : arms) {
    const base = join(import.meta.dirname, 'idle-run'),
      env = {
        HOME: join(base, 'h'),
        ORCA_USER_DATA: join(base, 'u'),
        USER: 'bench',
        SHELL: '/bin/bash'
      }
    rmSync(base, { recursive: true, force: true })
    mkdirSync(env.HOME, { recursive: true })
    mkdirSync(env.ORCA_USER_DATA)
    const t = performance.now(),
      c = spawn(join(d, 'orcad'), ['--json', '--port', '0'], {
        env: {
          ...env,
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
          TERM: 'xterm-256color',
          ORCA_BACKGROUND_LAUNCH: '1',
          ORCA_TELEMETRY_DISABLED: '1',
          DO_NOT_TRACK: '1',
          ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(base, 'act')
        },
        cwd: env.HOME,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    let said = ''
    c.stderr.on('data', (x) => (said = (said + x).slice(-2000)))
    await new Promise((ok, no) => {
      let o = ''
      c.stdout.on('data', (x) => (o += x).includes('orca_server_ready') && ok())
      c.on('exit', (k) => no(new Error(`${v} exit ${k} ${said}`)))
    })
    const start = Math.round(performance.now() - t)
    await sleep(60000)
    console.log(JSON.stringify({ r, v, start, ...usage(c.pid) }))
    const gone = new Promise((ok) => c.once('exit', ok))
    c.removeAllListeners('exit')
    c.once('exit', () => {})
    const over = new Promise((ok) => c.once('close', ok))
    c.kill('SIGTERM')
    await Promise.race([over, gone, sleep(20000)])
    c.kill('SIGKILL')
  }
}
process.exit(0)
