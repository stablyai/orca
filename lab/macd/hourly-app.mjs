// SCRATCH, CI only: set-up shared by hourly.mjs and hourly-wait.mjs.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import * as m from './mac-app.mjs'

const { LAB, UD, WORK, asset, say, verdict, sh, exact, alive, terms } = m
const NEW = process.env.NEW
/** Same service protocol as the hourly, so its service counts as the current one. */
export const BEFORE = '1.4.329'
const bunFile = (version, end = '') => readFileSync(join(LAB, 'dl', version, `${asset}${end}`))
let served = NEW
const srv = createServer((q, r) => {
  const body = bunFile(served, q.url.endsWith('.sha256') ? '.sha256' : '')
  r.setHeader('content-length', body.length)
  r.end(body)
})
await new Promise((ok) => {
  srv.listen(0, '127.0.0.1', ok)
})
export const installNew = (version = NEW) => {
  served = version
  m.install(version)
  m.serveHelper(`http://127.0.0.1:${srv.address().port}/${asset}`)
}
/** Published, so its Bun file comes from its real address. */
export const installBefore = (version = BEFORE) => {
  m.serveHelper('')
  m.install(version)
}
export const markers = () => sh(`ls "${UD}/runtime/bun-aot-failures" 2>/dev/null`)
export const shells = () => Object.values(terms).map((x) => x.pid)
export const allShellsLive = () => shells().every(alive)

export async function on(runtime, why) {
  const d = await m.only(runtime)
  verdict(d.runtime === runtime, `${why}: the daemon runs on ${runtime}`, JSON.stringify(d))
  return d
}

/** A new profile whose terminals run on `runtime`; both have the helper on disk. */
export async function serveOn(runtime, names) {
  m.forget()
  await m.profile()
  m.policy(1000, false)
  await m.open()
  m.cli(['repo', 'add', '--path', WORK, '--json'])
  await m.term('first')
  await on('node', 'before the download')
  await m.download()
  if (runtime === 'node') {
    await m.quit()
    m.policy(1001, true)
    await m.open()
  }
  m.forget()
  await m.restart()
  for (const n of names) {
    await m.term(n)
  }
  return on(runtime, 'start')
}

export const PROTOCOL = 77
export const daemonFile = (name) => join(UD, 'daemon', name)

function link(path, token, role) {
  return new Promise((ok, no) => {
    const s = connect({ path })
    let text = ''
    s.on('error', no)
    s.on('data', (b) => {
      text += b
      const lines = text.split('\n')
      text = lines.pop()
      for (const line of lines.map((l) => JSON.parse(l))) {
        if (line.type === 'hello') {
          ok(s)
        } else {
          s.emit('answer', line)
        }
      }
    })
    s.write(
      `${JSON.stringify({ type: 'hello', version: PROTOCOL, token, clientId: 'lab-chat', role })}\n`
    )
  })
}

const ask = (s, id, type, payload) =>
  new Promise((ok) => {
    s.on('answer', (x) => {
      if (x.id === id) {
        ok(x)
      }
    })
    setTimeout(() => ok({ error: 'no answer' }), 30_000)
    s.write(`${JSON.stringify({ id, type, payload })}\n`)
  })

/** A chat's agent in this service, started as the app does it, so it works on after the app quits. */
export async function chat(service) {
  const command = sh(`/bin/ps -ww -o args= -p ${exact(service)}`)
  const path = /--socket (.+?\.sock)/.exec(command)[1]
  const token = readFileSync(daemonFile(`daemon-v${PROTOCOL}.token`), 'utf8').trim()
  const owner = sh(`find "${m.APP}" -name orca-provider-exec -type f | head -1`)
  const control = await link(path, token, 'control')
  const stream = await link(path, token, 'stream')
  const spec = {
    command: '/bin/cat',
    args: [],
    cwd: m.HOME,
    env: { PATH: '/usr/bin:/bin' },
    ownerExecutable: owner
  }
  const made = await ask(control, 'lab-1', 'relaySpawn', { spec, chatKey: 'lab', agent: 'lab' })
  const { relayId, pid } = made.payload ?? made.result ?? {}
  say('chat started:', JSON.stringify(made).slice(0, 300))
  // Read once: a chat nobody ever read ends after a minute.
  const read = await ask(control, 'lab-2', 'relayAttach', { relayId, fromSeq: 0 })
  say('chat read:', JSON.stringify(read).slice(0, 300))
  control.destroy()
  stream.destroy()
  return pid
}
