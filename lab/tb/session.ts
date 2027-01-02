// LAB ONLY. One start of the app, without its window: node session.mjs USERDATA VERSION make|open
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createOutOfProcessLauncher } from '@W/src/main/daemon/launch/daemon-out-of-process-launcher'
import { getDaemonRuntimeDir } from '@W/src/main/daemon/launch/daemon-launch-paths'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '@W/src/main/daemon/launch/daemon-spawner'
import { DaemonClient } from '@W/src/main/daemon/transport/client/daemon-client'
import { createLegacyDaemonAdapters } from '@W/src/main/daemon/providers/routing/daemon-legacy-adapters'
import { PROTOCOL_VERSION } from '@W/src/main/daemon/protocol/daemon-protocol-version'
import { setAppEnvironment } from '@W/src/shared/app-lifecycle/app-environment'
import { resolveDetachedRustPtyHostEndpoint } from '@W/src/main/pty/rust-pty-host/rust-pty-host-endpoint'
const [userData, version, mode] = process.argv.slice(2),
  T0 = Date.now(),
  sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)),
  WIN = process.platform === 'win32',
  OLD = Number(process.env.LAB_OLD ?? 82),
  CHAT = process.env.LAB_CHAT === '1',
  ADDRESSES = [...new Set([PROTOCOL_VERSION, OLD, 82, 81, 80, 79, 78, 77, 76])]
mkdirSync(userData, { recursive: true })
Object.assign(process, { type: 'browser', resourcesPath: join(import.meta.dirname, 'none') })
setAppEnvironment({
  getPath: (n: string) => (n === 'userData' ? userData : homedir()),
  getVersion: () => version,
  isPackaged: () => false,
  getAppPath: () => join(import.meta.dirname, 'app')
} as never)
const dir = getDaemonRuntimeDir(),
  ep = {
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir),
    pidPath: getDaemonPidPath(dir)
  }
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'lab-app'), String(process.pid))
const said: string[] = []
console.warn = (...a) => void said.push(`${Date.now() - T0} ${a.join(' ').slice(0, 220)}`)
console.log = console.warn
console.error = console.warn
const launch = createOutOfProcessLauncher(dir),
  why = (e: unknown) => String((e as Error).message ?? e).slice(0, 110)
const go = async () => {
  const t = Date.now()
  try {
    const h = await launch(ep)
    return { ms: Date.now() - t, pid: h.observedIdentity?.pid, inherited: h.inheritedSessions }
  } catch (e) {
    return { ms: Date.now() - t, error: why(e) }
  }
}
const env = WIN
  ? { ...process.env, PROMPT: '$G' }
  : { PATH: '/usr/bin:/bin', HOME: userData, TERM: 'xterm-256color', PS1: 'HO> ' }
type Made = { pid?: number; isNew?: boolean }
const create = (c: DaemonClient, id: string) =>
  c.request<Made>(
    'createOrAttach',
    {
      sessionId: id,
      cols: 80,
      rows: 24,
      cwd: userData,
      env,
      shellOverride: WIN ? 'cmd.exe' : '/bin/sh'
    },
    15000
  )
const connect = async (version = PROTOCOL_VERSION) => {
  const c = new DaemonClient(
    version === PROTOCOL_VERSION
      ? ep
      : {
          socketPath: getDaemonSocketPath(dir, version),
          tokenPath: getDaemonTokenPath(dir, version),
          protocolVersion: version
        }
  )
  await c.ensureConnectedWithin(1500)
  return c
}
const type = (c: DaemonClient, id: string, data: string) =>
  c.request('write', { sessionId: id, data: `${data}\r` }, 2000)
const lines = (f: string) => {
  try {
    return readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => l.trim()).length
  } catch {
    return 0
  }
}
/** True only when one input runs exactly once. */
const answers = async (c: DaemonClient, id: string) => {
  const f = join(userData, `said-${id}-${Math.random().toString(36).slice(2)}`)
  await type(c, id, `echo yes>>"${f}"`)
  for (let i = 0; i < 100 && !lines(f); i++) {
    await sleep(50)
  }
  await sleep(100)
  return lines(f) === 1 ? true : `ran ${lines(f)} times`
}
const list = async (c: DaemonClient) =>
  (
    await c.request<{ sessions: { sessionId: string; isAlive?: boolean }[] }>(
      'listSessions',
      undefined,
      3000
    )
  ).sessions
    .filter((s) => s.isAlive !== false)
    .map((s) => s.sessionId)
/** Every running daemon at any address it may have, with its live terminals and chats. */
const places = async () => {
  const found: { at: number; pid?: number; alive: string[]; chats: number }[] = []
  for (const at of ADDRESSES) {
    try {
      const c = await connect(at),
        pid = c.getDaemonIdentity()?.pid,
        alive = await list(c),
        relays = await c
          .request<{ relays?: unknown[] }>('relayList', undefined, 3000)
          .catch(() => null)
      c.disconnect()
      if (!found.some((f) => f.pid === pid)) {
        found.push({ at, pid, alive, chats: relays?.relays?.length ?? 0 })
      }
    } catch {}
  }
  return found
}
/** The daemon that lists the old terminals; it may be at another address than the newest one. */
const holder = async (c: DaemonClient) => {
  if ((await list(c)).includes('b')) {
    return c
  }
  for (const at of ADDRESSES.slice(1)) {
    const h = await connect(at).catch(() => null)
    if (h && (await list(h).catch(() => [] as string[])).includes('b')) {
      return h
    }
    h?.disconnect()
  }
  return c
}
/** Where a user's other client finds the old terminals during the takeover. */
const inTheWindow = async () => {
  if (!CHAT) {
    return await connect(OLD)
  }
  for (const at of [81, 82]) {
    const c = await connect(at).catch(() => null)
    if (c && (await list(c).catch(() => [] as string[])).includes('b')) {
      return c
    }
    c?.disconnect()
  }
  throw new Error('nobody has b')
}
const out: Record<string, unknown> = { mode, version }
if (mode === 'make') {
  out.launch = await go()
  const c = await connect().catch((e) => {
      throw new Error(`${why(e)}; launch ${JSON.stringify(out.launch)}; ${said.join(' | ')}`)
    }),
    pids: Record<string, unknown> = {}
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    pids[id] = (await create(c, id)).pid
  }
  for (const id of Object.keys(pids)) {
    for (let i = 0; (await answers(c, id)) !== true; i++) {
      if (i > 3) {
        throw new Error(`no answer ${id}`)
      }
    }
  }
  // a numbers its lines; d ends by itself with the step at which the new daemon stops.
  const go_ = join(dir, 'lab-go')
  await type(
    c,
    'd',
    WIN
      ? `for /L %i in (1,0,2) do @(if exist "${go_}" exit 7) & ping -n 1 127.0.0.1 >nul`
      : `while [ ! -f "${go_}" ]; do sleep 0.01; done; exit 7`
  )
  await type(
    c,
    'a',
    WIN
      ? 'for /L %i in (1,1,99999) do @(echo N %i . & ping -n 1 127.0.0.1 >nul)'
      : 'i=0; while :; do i=$((i+1)); echo N $i .; sleep 0.02; done'
  )
  if (CHAT) {
    const { relayId, pid } = await c.request<{ relayId?: string; pid?: number }>('relaySpawn', {
      chatKey: 'chat',
      spec: {
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000);process.stdin.resume()'],
        cwd: userData,
        ownerExecutable: process.env.LAB_PROVIDER,
        env: WIN ? { ...process.env } : { PATH: '/usr/bin:/bin' }
      }
    })
    if (!relayId) {
      throw new Error('no chat')
    }
    // Orca ends a chat no app attached to within 60 s.
    await c.request('relayAttach', {
      relayId,
      fromSeq: 0,
      policy: { idleStopMs: null, markers: [] }
    })
    out.chat = pid
  }
  await sleep(700)
  out.pids = pids
  out.hostPid = JSON.parse(
    readFileSync(resolveDetachedRustPtyHostEndpoint(dir).pidPath, 'utf8')
  ).pid
} else {
  const hit = join(dir, 'lab-go'),
    window: Record<string, unknown> = {}
  let over = !existsSync(join(dir, 'lab-do')) && mode !== 'again'
  // Another client of the user's, in the moment between the claim and its end: a new size for b, a close for e.
  const meanwhile = (async () => {
    while (!existsSync(hit) && !over) {
      await sleep(3)
    }
    if (over) {
      return
    }
    const t = Date.now()
    for (const [what, payload] of [
      ['resize', { sessionId: 'b', cols: 101, rows: 33 }],
      ['kill', { sessionId: 'e' }]
    ] as const) {
      const errors: unknown[] = []
      for (let i = 0; ; i++) {
        const sent = Date.now()
        try {
          const c = await inTheWindow()
          await c.request(what, payload, 3000)
          c.disconnect()
          window[what] = { at: Date.now() - t, tries: i + 1, errors }
          break
        } catch (e) {
          // The app that died with the daemon may have closed it in its last moment; the daemon's log must show that.
          if (what === 'kill' && mode === 'again' && why(e) === 'Session not found: e') {
            window[what] = { at: Date.now() - t, tries: i + 1, errors, already: true }
            break
          }
          if (errors.length < 5) {
            errors.push([sent, Date.now(), why(e)])
          }
          if (Date.now() - t > 20000) {
            window[what] = { error: why(e), errors }
            break
          }
          await sleep(25)
        }
      }
    }
  })()
  out.launch = await go()
  if (PROTOCOL_VERSION !== OLD || CHAT) {
    const t = Date.now()
    const left = await createLegacyDaemonAdapters(dir, join(userData, 'history'), {
      ...ep,
      protocolVersion: PROTOCOL_VERSION
    })
    out.moved = { ms: Date.now() - t, left: left.length }
    await connect().then(
      (c) => c.disconnect(),
      async () => void (out.respawn = await go())
    )
  }
  const opened = Date.now()
  // What the open app meets from now on, until the old terminals and a new one answer.
  const seen: unknown[] = []
  // One new terminal is enough: the machine allows only so many.
  let n = 0,
    opensNew = ''
  while (Date.now() - opened < 25000) {
    const r: Record<string, unknown> = { at: Date.now() - opened }
    try {
      const c = await connect()
      r.pid = c.getDaemonIdentity()?.pid
      const h = await holder(c)
      r.holder = h.getDaemonIdentity()?.pid
      r.alive = await list(h)
      for (const id of ['b', 'c']) {
        r[id] = (r.alive as string[]).includes(id) ? await answers(h, id).catch(why) : 'gone'
      }
      if (opensNew !== 'yes') {
        opensNew = await create(c, `new${version}${n++}`).then(
          (x) => (x.pid && x.isNew !== false ? 'yes' : JSON.stringify(x).slice(0, 80)),
          why
        )
      }
      r.fresh = opensNew
      h.disconnect()
      c.disconnect()
    } catch (e) {
      r.error = why(e)
      r.relaunch = await go()
    }
    r.places = await places()
    seen.push(r)
    if (r.b === true && r.c === true && r.fresh === 'yes') {
      break
    }
    await sleep(500)
  }
  over = true
  out.looked = Date.now()
  await meanwhile
  out.windowDone = Date.now()
  out.window = window
  out.seen = seen
  try {
    await sleep(400)
    const c = await holder(await connect()),
      f = join(userData, 'size')
    out.alive = await list(c)
    await type(c, 'b', WIN ? `mode con >"${f}"` : `stty size >"${f}"`)
    for (
      let i = 0;
      i < 100 && !/\d+\D+\d+/.test(existsSync(f) ? readFileSync(f, 'utf8') : '');
      i++
    ) {
      await sleep(50)
    }
    await sleep(100)
    out.size = existsSync(f) ? readFileSync(f, 'utf8').match(/\d+/g)?.slice(0, 2).map(Number) : null
    // cmd.exe puts the command it runs in the window's title, so the title can hold the newest line too.
    const t = JSON.stringify(await c.request('getSnapshot', { sessionId: 'a' }, 5000), (k, v) =>
        /title/i.test(k) ? undefined : v
      ),
      all = [...t.matchAll(/N (\d+) \./g)].map((m) => Number(m[1]))
    out.lines = {
      first: all[0],
      last: all.at(-1),
      missing: all.slice(1).reduce((s, v, i) => s + Math.max(0, v - all[i] - 1), 0),
      repeated: all.length - new Set(all).size
    }
    // Where a line stands twice: which part of the answer, and the text around it.
    const twice = [...new Set(all.filter((v, i) => all.indexOf(v) !== i))].slice(0, 3)
    out.twice = twice.map((v) =>
      [...t.matchAll(new RegExp(`N ${v} \\.`, 'g'))].map((m) => ({
        at: m.index,
        part: [...t.slice(0, m.index).matchAll(/"(\w+)":/g)].at(-1)?.[1],
        text: t.slice(Math.max(0, m.index - 90), m.index + 90)
      }))
    )
    c.disconnect()
  } catch (e) {
    out.failed = why(e)
  }
}
out.said = said.slice(0, 12)
out.began = T0
out.ends = Date.now()
process.stdout.write(`${JSON.stringify(out)}\n`)
process.exit(0)
