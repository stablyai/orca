// One app start per process: the real start, Restart, switch and marker code around the signed terminal services.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import {
  hasBunAotDisabledAfterFailureMarker
} from '../../../../src/main/bun-runtime/bun-aot-runtime-boot'
import {
  prepareStagedBunAotHelpers,
  reportStagedBunAotHelperTrips
} from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { initDaemonPtyProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-init'
import { getDaemonProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-state'
import { getDaemonPidPath, getDaemonSocketPath } from '../../../../src/main/daemon/launch/daemon-spawner'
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
import { JIT_VERSION, prepareCopy, profile, proveIdentity, resourcesPath } from './launchd-proof-app'
import { commandLine, isAlive, run, runtimeOf, type Runtime } from './macos-process-inspection'

const SWITCH = DAEMON_JIT_HELPERS.darwin!
const wanted = process.env.HANG_RUNTIME as Runtime
profile.userData = process.env.HANG_PROFILE ?? ''
profile.version = JIT_VERSION
const statePath = join(profile.userData, 'hang-state.json')
const state: { pid: number; ids: string[] } = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { pid: 0, ids: [] }
const say = (what: string, row: unknown) => console.log(`HANG ${JSON.stringify([what, row])}`)
const servicePid = (): number => readPidFile(getDaemonPidPath(getDaemonRuntimeDir()))?.pid ?? 0
const services = (): number[] =>
  run('/bin/ps', ['axww', '-o', 'pid=,args='])
    .split('\n')
    .filter((l) => l.includes(profile.userData) && l.includes('--launch-nonce') && !l.includes('sandbox-exec'))
    .map((l) => Number(l.trim().split(/\s+/)[0]))

type Attempt = { main: boolean; atMs: number; tookMs: number; error: string | null }
let pressedAt = 0
const attempts: Attempt[] = []
const connect = Reflect.get(DaemonClient.prototype, 'ensureConnectedWithTimeout')
Reflect.set(DaemonClient.prototype, 'ensureConnectedWithTimeout', async function (this: DaemonClient, ...a: unknown[]) {
  const from = performance.now()
  const main = Reflect.get(this, 'socketPath') === getDaemonSocketPath(getDaemonRuntimeDir())
  const was = this.isConnected()
  const note = (error: string | null) =>
    pressedAt &&
    !was &&
    attempts.push({ main, atMs: Math.round(from - pressedAt), tookMs: Math.round(performance.now() - from), error })
  try {
    const r = await Reflect.apply(connect, this, a)
    note(null)
    return r
  } catch (error) {
    note(String(error instanceof Error ? error.constructor.name : error))
    throw error
  }
})

async function start(): Promise<void> {
  writeFileSync(
    join(profile.userData, 'bun-aot-staged-helpers-policy-stable.json'),
    JSON.stringify({ revision: 1_000, helpers: wanted === 'bun-jit' ? { [SWITCH]: { rolloutPercent: 0 } } : {} })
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
  await withManualRetry(init as never, (signal) => init({ signal, lazy: false }))(new AbortController().signal).catch(
    (error: unknown) => {
      failed = String(error instanceof Error ? error.message : error).slice(0, 300)
    }
  )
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
async function open(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { id } = await getDaemonProvider()!.spawn({ cols: 80, rows: 24, cwd: homedir(), env: { PS1: '$ ' } })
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
async function restart(thawAfterMs?: number): Promise<void> {
  const frozen = state.pid || servicePid()
  state.pid = frozen
  const press = createDaemonRestartHandler()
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
  say('restart', { result, askedAfterMs, tookMs, thawedAtMs, endedAtMs, attempts: [...attempts], ...now() })
}
async function main(): Promise<void> {
  for (const step of (process.env.HANG_STEPS ?? '').split(' ')) {
    const [name, value] = step.split(':')
    if (name === 'prepare') {
      await prepareCopy('node')
      await prepareCopy('bun-jit')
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
      process.kill(state.pid, 'SIGSTOP')
    } else if (name === 'thaw') {
      process.kill(state.pid, 'SIGCONT')
    } else if (name === 'wait') {
      await delay(Number(value))
    } else if (name === 'restart') {
      await restart(value === undefined ? undefined : Number(value))
    } else if (name === 'works') {
      await works()
    }
    say('marker', await hasBunAotDisabledAfterFailureMarker(profile.userData, JIT_VERSION, SWITCH))
  }
  writeFileSync(statePath, JSON.stringify(state))
}
main()
  .catch((error: unknown) => {
    console.log(`HANG ${JSON.stringify(['broke', String(error instanceof Error ? error.stack : error).slice(0, 900)])}`)
    process.exitCode = 1
  })
  .finally(() => process.exit())
