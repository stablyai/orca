// LAB ONLY, on a disposable CI Mac: starts the signed app hidden and connects it to an SSH host. node app.mjs <app> <user> <key>
import { spawn } from 'node:child_process'
import { existsSync, openSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
const [app, username, identityFile] = process.argv.slice(2)
if (!process.env.GITHUB_ACTIONS) {
  throw new Error('CI only')
}
const F = `${homedir()}/Library/Application Support/orca/orca-runtime.json`,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = openSync(`${process.env.LAB}/app-${username}.log`, 'a')
const c = spawn(`${app}/Contents/MacOS/Orca`, [], {
  detached: true,
  stdio: ['ignore', log, log],
  env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', GITHUB_TOKEN: '', GH_TOKEN: '' }
})
console.log('app pid', c.pid)
const rpc = (method, params = null) =>
  new Promise((ok, no) => {
    const m = JSON.parse(readFileSync(F, 'utf8')),
      s = createConnection(m.transports.find((t) => t.kind === 'unix').endpoint)
    let b = ''
    s.on('error', no)
    s.on('close', () => no(new Error(`${method}: closed`)))
    s.on('connect', () => s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`))
    s.on('data', (d) => {
      b += d
      if (!b.endsWith('\n')) {
        return
      }
      const l = b.trim().split('\n').map((x) => JSON.parse(x)).find((x) => !x._keepalive)
      if (l) {
        l.ok ? ok(l.result) : no(new Error(method + JSON.stringify(l.error)))
        s.destroy()
      }
    })
  })
const until = async (what, seconds, f) => {
  let last
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(2000)) {
    try {
      const v = await f()
      if (v) {
        return v
      }
    } catch (e) {
      last = e.message
    }
  }
  throw new Error(`${what}: ${last}`)
}
try {
  const status = await until('the app never answered', 180, () => existsSync(F) && rpc('status.get'))
  console.log('app version', status.appVersion)
  const known = process.env.AGAIN && { id: process.env.AGAIN }
  const { target } = known ? { target: known } : await rpc('ssh.addTarget', { target: { label: 'lab', host: '127.0.0.1', port: 22, username, identityFile, identitiesOnly: true } })
  const state = await until('no SSH connection', 600, async () => {
    const r = await rpc('ssh.connect', { targetId: target.id })
    return r.state?.status === 'connected' && r.state
  })
  console.log('target', target.id)
  console.log('CONNECTED', JSON.stringify(state).slice(0, 600))
  process.exit(0)
} catch (e) {
  console.log('CONNECT FAILED', e.message)
  process.exit(1)
}
