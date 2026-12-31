// One app start per process: the real start, Restart, switch and marker code around the signed terminal services.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { hasBunAotDisabledAfterFailureMarker } from '../../../../src/main/bun-runtime/bun-aot-runtime-boot'
import {
  prepareStagedBunAotHelpers,
  reportStagedBunAotHelperTrips
} from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { initDaemonPtyProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-init'
import { getDaemonProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-state'
import {
  getDaemonPidPath,
  getDaemonSocketPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import { readDaemonPidRecord as readPidFile } from '../../../../src/main/daemon/endpoint/identity/daemon-endpoint-incarnation'
import { DaemonClient } from '../../../../src/main/daemon/transport/client/daemon-client'
import { createDaemonRestartHandler } from '../../../../src/main/ipc/pty/ipc/daemon-restart-confirmation'
import {
  reportDaemonError,
  withManualRetry
} from '../../../../src/main/startup/pty-startup/desktop-daemon-retry'
import {
  DAEMON_JIT_HELPERS,
  setInstalledBunAotRuntimePath
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import { Session } from './launchd-daemon-session'
import {
  below,
  endChatAround,
  lookAside,
  startChat,
  waitForCurrentToEnd,
  type ChatHost
} from './launchd-moved-aside'
import { askShellPid, isQueryHelper, lookOlder, nameOf } from './launchd-older-service'
import {
  JIT_VERSION,
  prepareCopy,
  profile,
  proveIdentity,
  resourcesPath
} from './launchd-proof-app'
import { commandLine, isAlive, run, runtimeOf, type Runtime } from './macos-process-inspection'

const SWITCH = DAEMON_JIT_HELPERS.darwin!
let wanted = process.env.HANG_RUNTIME as Runtime
profile.userData = process.env.HANG_PROFILE ?? ''
profile.version = JIT_VERSION
const statePath = join(profile.userData, process.env.HANG_STATE ?? 'hang-state.json')
const state: {
  pid: number
  ids: string[]
  shells?: number[]
  shellPid?: number
  chat?: ChatHost
} = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { pid: 0, ids: [] }
const say = (what: string, row: unknown) => console.log(`HANG ${JSON.stringify([what, row])}`)
const servicePid = (): number => readPidFile(getDaemonPidPath(getDaemonRuntimeDir()))?.pid ?? 0
const services = (): number[] =>
  run('/bin/ps', ['axww', '-o', 'pid=,args='])
    .split('\n')
    .filter(
      (l) =>
        l.includes(profile.userData) && l.includes('--launch-nonce') && !l.includes('sandbox-exec')
    )
    .map((l) => Number(l.trim().split(/\s+/)[0]))

type Attempt = { main: boolean; atMs: number; tookMs: number; error: string | null }
let pressedAt = 0
const attempts: Attempt[] = []
const connect = Reflect.get(DaemonClient.prototype, 'ensureConnectedWithTimeout')
Reflect.set(
  DaemonClient.prototype,
  'ensureConnectedWithTimeout',
  async function (this: DaemonClient, ...a: unknown[]) {
    const from = performance.now()
    const main = Reflect.get(this, 'socketPath') === getDaemonSocketPath(getDaemonRuntimeDir())
    const was = this.isConnected()
    const note = (error: string | null) =>
      pressedAt &&
      !was &&
      attempts.push({
        main,
        atMs: Math.round(from - pressedAt),
        tookMs: Math.round(performance.now() - from),
        error
      })
    try {
      const r = await Reflect.apply(connect, this, a)
      note(null)
      return r
    } catch (error) {
      note(String(error instanceof Error ? error.constructor.name : error))
      throw error
    }
  }
)

async function start(): Promise<void> {
  writeFileSync(
    join(profile.userData, 'bun-aot-staged-helpers-policy-stable.json'),
    JSON.stringify({
      revision: 1_000,
      helpers: wanted === 'bun-jit' ? { [SWITCH]: { rolloutPercent: 0 } } : {}
    })
  )
  setInstalledBunAotRuntimePath(join(resourcesPath, 'runtime', 'bun-aot', 'orca-runtime'))
  await prepareStagedBunAotHelpers({
    userDataPath: profile.userData,
    appVersion: JIT_VERSION,
    resourcesPath,
    isPackaged: true,
    enrollment: 'opt_in',
    bucket: null,
    isOptedOut: () => false
  })
  reportStagedBunAotHelperTrips()
  const init = async (o: { signal: AbortSignal; lazy: boolean; [k: string]: unknown }) =>
    initDaemonPtyProvider(o.signal, {
      ...o,
      macosLoginSessionWatch: true,
      preserveUnresponsiveWork: true,
      onDemand: o.lazy,
      onOnlyOlderDaemonsAdopted: o.lazy ? undefined : reportDaemonError
    })
  const from = performance.now()
  let failed: string | null = null
  await withManualRetry(init as never, (signal) => init({ signal, lazy: false }))(
    new AbortController().signal
  ).catch((error: unknown) => {
    failed = String(error instanceof Error ? error.message : error).slice(0, 300)
  })
  say('start', { tookMs: Math.round(performance.now() - from), failed, ...now() })
}
const now = () => {
  const pid = servicePid()
  return {
    service: pid,
    runtime: pid && isAlive(pid) ? runtimeOf(pid) : null,
    before: state.pid,
    beforeGone: state.pid ? !isAlive(state.pid) : null,
    running: services()
  }
}
/** Where the service listens, and who answers there. The service binds under a temporary name and links it to the real one. */
async function socket(): Promise<void> {
  const dir = getDaemonRuntimeDir()
  const resolved = getDaemonSocketPath(dir)
  const usual = join(dir, resolved.split('/').at(-1)!)
  const service = servicePid()
  const out = (cmd: string, ...a: string[]) => {
    const r = spawnSync(cmd, a, { encoding: 'utf8', timeout: 20_000 })
    return {
      lines: r.stdout.trim().split('\n').filter(Boolean),
      error: r.stderr.trim().slice(0, 200)
    }
  }
  // The kernel's answer: the process that listens behind this path (LOCAL_PEERPID).
  const peer = out(
    '/usr/bin/python3',
    '-I',
    '-c',
    'import socket,sys\ns=socket.socket(socket.AF_UNIX)\ns.settimeout(5)\ns.connect(sys.argv[1])\nprint(s.getsockopt(0,2))',
    resolved
  )
  const session = new Session({} as never)
  let helloPid = 0
  let helloError: string | null = null
  try {
    await session.client.ensureConnected()
    helloPid = session.pid
  } catch (error) {
    helloError = String(error).slice(0, 200)
  }
  session.client.disconnect()
  const inode = (path: string) => {
    try {
      const x = statSync(path)
      return { dev: x.dev, ino: x.ino, links: x.nlink, socket: x.isSocket() }
    } catch (error) {
      return String((error as NodeJS.ErrnoException).code)
    }
  }
  const real = existsSync(resolved) ? realpathSync(resolved) : resolved
  const listed = service
    ? out('/usr/sbin/lsof', '-nP', '-a', '-U', '-p', String(service), '-FftdDin')
    : { lines: [], error: 'no service' }
  const names = [...new Set(listed.lines.filter((l) => l.startsWith('n/')).map((l) => l.slice(1)))]
  const peerPid = Number(peer.lines[0] ?? 0)
  say('socket', {
    refused: existsSync(join(dir, '.socket-bind-refused')),
    short: resolved.startsWith('/tmp/.orca-daemon-'),
    exists: existsSync(resolved),
    usualExists: resolved !== usual && existsSync(usual),
    ownedByService:
      service > 0 &&
      peerPid === service &&
      helloPid === service &&
      services().join() === String(service),
    service,
    peerPid,
    helloPid,
    helloError,
    running: services(),
    peerError: peer.error,
    resolved,
    real,
    inode: inode(resolved),
    listed: names.map((name) => ({
      name,
      now: inode(name),
      foundByThisName: out('/usr/sbin/lsof', '-t', name).lines
    })),
    lsofRaw: listed,
    foundByPath: out('/usr/sbin/lsof', '-t', resolved),
    foundByRealPath: out('/usr/sbin/lsof', '-t', real)
  })
}
async function open(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { id } = await getDaemonProvider()!.spawn({
      cols: 80,
      rows: 24,
      cwd: homedir(),
      env: { PS1: '$ ' }
    })
    state.ids.push(id)
  }
  state.pid = servicePid()
  say('opened', { terminals: state.ids.length, ...now() })
}
async function works(): Promise<void> {
  const provider = getDaemonProvider()
  if (!provider) {
    say('works', { terminal: false, why: 'no provider', ...now() })
    return
  }
  let out = ''
  const off = provider.onData((e) => void (out += e.data))
  const { id } = await provider.spawn({ cols: 80, rows: 24, cwd: homedir(), env: { PS1: '$ ' } })
  provider.write(id, 'echo works-$((40+2))\r')
  for (let i = 0; i < 400 && !out.includes('works-42'); i++) {
    await delay(50)
  }
  off()
  const session = new Session({} as never)
  let identity = 'same signature as the app, own launchd job, no fork'
  try {
    await session.client.ensureConnected()
    await proveIdentity(session, runtimeOf(session.pid))
  } catch (error) {
    identity = String(error)
  }
  session.client.disconnect()
  await provider.shutdown(id, { immediate: true })
  say('works', { terminal: out.includes('works-42'), identity, ...now() })
}
/** The PR's handler is an object, its parent's a function. */
const pressRestart = (made: unknown) =>
  (typeof made === 'function' ? made : (made as { restart: unknown }).restart) as (
    e: null,
    token?: string
  ) => Promise<Answer>
async function restart(thawAfterMs?: number): Promise<void> {
  const frozen = state.pid || servicePid()
  state.pid = frozen
  const press = pressRestart(createDaemonRestartHandler())
  attempts.length = 0
  pressedAt = performance.now()
  let thawedAtMs: number | null = null
  if (thawAfterMs !== undefined) {
    void delay(thawAfterMs).then(() => {
      if (isAlive(frozen)) {
        process.kill(frozen, 'SIGCONT')
        thawedAtMs = Math.round(performance.now() - pressedAt)
      }
    })
  }
  let endedAtMs: number | null = null
  const watch = setInterval(() => {
    if (endedAtMs === null && !isAlive(frozen)) {
      endedAtMs = Math.round(performance.now() - pressedAt)
    }
  }, 10)
  let result = await press(null)
  const asked = 'reason' in result && result.reason === 'confirmation-required'
  const askedAfterMs = asked ? Math.round(performance.now() - pressedAt) : null
  if (!result.success && 'adoptedNonce' in result) {
    result = await press(null, result.adoptedNonce)
  }
  const tookMs = Math.round(performance.now() - pressedAt)
  clearInterval(watch)
  pressedAt = 0
  say('restart', {
    result,
    askedAfterMs,
    tookMs,
    thawedAtMs,
    endedAtMs,
    attempts: [...attempts],
    ...now()
  })
}
type Answer = {
  success: boolean
  reason?: string
  adoptedNonce?: string
  olderServiceKept?: boolean
}
/** What the window does, question by question. `when`: do that before the first answer, or that many ms after it. */
async function ask(when?: string): Promise<void> {
  const old = state.pid
  const made = createDaemonRestartHandler() as never as
    | ((e: null, token?: string) => Promise<Answer>)
    | { restart: (e: null, token?: string) => Promise<Answer>; confirmSilent: () => string | null }
  const press = pressRestart(made)
  attempts.length = 0
  pressedAt = performance.now()
  const at = () => Math.round(performance.now() - pressedAt)
  let endedAtMs: number | null = null
  let thawedAtMs: number | null = null
  const watch = setInterval(() => {
    if (endedAtMs === null && !isAlive(old)) {
      endedAtMs = at()
    }
  }, 10)
  const questions: unknown[] = []
  let other = 0
  const question = (kind: string, from?: Answer) =>
    questions.push({
      kind,
      olderServiceKept: from?.olderServiceKept ?? false,
      atMs: at(),
      oldAlive: isAlive(old),
      shellsAlive: (state.shells ?? []).filter(isAlive).length,
      other,
      otherAlive: other ? isAlive(other) : null
    })
  const thaw = () => {
    if (isAlive(old)) {
      process.kill(old, 'SIGCONT')
      thawedAtMs = at()
    }
  }
  let token = typeof made === 'function' ? undefined : (made.confirmSilent() ?? undefined)
  question(token ? 'silent' : 'plain')
  if (when === 'thaw') {
    thaw()
    await delay(3000)
  } else if (when === 'other') {
    process.kill(old, 'SIGKILL')
    const r = spawnSync(process.execPath, process.argv.slice(1), {
      encoding: 'utf8',
      env: { ...process.env, HANG_STEPS: 'start open:1' }
    })
    other = servicePid()
    say('other', { status: r.status, other, old, out: r.stdout.slice(-600) })
  } else if (when !== undefined) {
    void delay(Number(when)).then(thaw)
  }
  const confirmedAtMs = at()
  let result = await press(null, token)
  for (let i = 0; i < 4 && !result.success; i++) {
    if (result.reason === 'stale') {
      question('plain')
      result = await press(null)
    } else if (result.adoptedNonce) {
      question('adopted', result)
      token = result.adoptedNonce
      result = await press(null, token)
    } else {
      break
    }
  }
  const tookMs = at()
  clearInterval(watch)
  pressedAt = 0
  state.shells = undefined
  say('ask', {
    result,
    questions,
    confirmedAtMs,
    tookMs,
    thawedAtMs,
    endedAtMs,
    attempts: [...attempts],
    other,
    otherAlive: other ? isAlive(other) : null,
    ...now()
  })
}
let chatEnded: Awaited<ReturnType<typeof endChatAround>> | null = null
async function main(): Promise<void> {
  for (const step of (process.env.HANG_STEPS ?? '').split(' ')) {
    const [name, value] = step.split(':')
    if (name === 'prepare') {
      await prepareCopy('node')
      await prepareCopy('bun-jit')
    } else if (name === 'copy') {
      await prepareCopy('node')
    } else if (name === 'shells') {
      state.shellPid = await askShellPid(state.ids[0]!)
      await delay(5000)
      const all = below(state.pid)
      const leftOut = all.filter((pid) => isQueryHelper(pid, state.pid))
      state.shells = all.filter((pid) => !leftOut.includes(pid))
      say('shells', {
        shellPid: state.shellPid,
        names: state.shells.map(nameOf),
        leftOut: leftOut.map(nameOf)
      })
    } else if (name === 'older') {
      const { running } = now()
      say('older', { ...(await lookOlder()), running })
    } else if (name === 'start') {
      await start()
    } else if (name === 'open') {
      await open(Number(value))
    } else if (name === 'close') {
      for (const id of state.ids.splice(0)) {
        await getDaemonProvider()!.shutdown(id, { immediate: true })
      }
    } else if (name === 'freeze') {
      if (!commandLine(state.pid).includes(profile.userData)) {
        throw new Error('not our service')
      }
      state.shells = below(state.pid)
      process.kill(state.pid, 'SIGSTOP')
    } else if (name === 'thaw') {
      process.kill(state.pid, 'SIGCONT')
    } else if (name === 'wait') {
      await delay(Number(value))
    } else if (name === 'restart') {
      await restart(value === undefined ? undefined : Number(value))
    } else if (name === 'ask') {
      await ask(value)
    } else if (name === 'anonymous') {
      // As a record written by an app version without launch nonces.
      const file = getDaemonPidPath(getDaemonRuntimeDir())
      const { launchNonce: _dropped, ...record } = JSON.parse(readFileSync(file, 'utf8'))
      writeFileSync(file, JSON.stringify(record))
    } else if (name === 'refused') {
      mkdirSync(getDaemonRuntimeDir(), { recursive: true, mode: 0o700 })
      writeFileSync(join(getDaemonRuntimeDir(), '.socket-bind-refused'), '', { mode: 0o600 })
    } else if (name === 'socket') {
      await socket()
    } else if (name === 'works') {
      await works()
    } else if (name === 'other') {
      wanted = wanted === 'node' ? 'bun-jit' : 'node'
    } else if (name === 'chat') {
      state.chat = await startChat()
    } else if (name === 'gone') {
      say('gone', await waitForCurrentToEnd())
    } else if (name === 'endchat') {
      chatEnded = await endChatAround(state.chat!, value!)
    } else if (name === 'ended') {
      say('ended', { ...(await chatEnded!()), ...now() })
    } else if (name === 'aside') {
      // From here on "the service" is the one at the usual address.
      state.pid = servicePid()
      say('aside', { ...(await lookAside(state.chat!)), ...now() })
    }
    say('marker', await hasBunAotDisabledAfterFailureMarker(profile.userData, JIT_VERSION, SWITCH))
  }
  writeFileSync(statePath, JSON.stringify(state))
}
main()
  .catch((error: unknown) => {
    console.log(
      `HANG ${JSON.stringify(['broke', String(error instanceof Error ? error.stack : error).slice(0, 900)])}`
    )
    process.exitCode = 1
  })
  .finally(() => process.exit())
