// Stands in for Orca's main process around the real daemon launcher.
import { randomBytes } from 'node:crypto'
import { chmodSync, createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  describeMacDaemonCopy,
  getMacDaemonBundleRoot,
  materializeMacDaemonBundle
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import {
  findReadyMacDaemonJitCopy,
  listReadyMacDaemonJitCopies,
  recordMacDaemonJitReady
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { installMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-install'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../../../../src/main/daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import { daemonJitDownloadUrl } from '../../../../src/main/bun-runtime/daemon-jit-download'
import {
  setBunAotFallbackObserver,
  setBunAotReadyObserver
} from '../../../../src/main/bun-runtime/bun-aot-runtime-health'
import { setAppEnvironment } from '../../../../src/shared/app-lifecycle/app-environment'
import {
  resolveDaemonJitRuntimePath,
  setStagedBunAotHelperResolver
} from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
import { Session } from './launchd-daemon-session'
import {
  check,
  codeIdentity,
  commandLine,
  isAlive,
  launchdService,
  run,
  runtimeOf,
  uuidOf,
  type Runtime
} from './macos-process-inspection'

export const [appPath = '', phase = 'lifecycle', reportPath = ''] = process.argv.slice(2)
export const resourcesPath = join(appPath, 'Contents', 'Resources')
/** The app being updated, and the version whose JIT helper the release assets hold. */
// Only a newer version of the same channel is fetched ahead.
export const JIT_VERSION = process.env.NEW ?? ''
// Fetching ahead stays within one channel.
export const INSTALLED_VERSION = JIT_VERSION.includes('-')
  ? '1.4.325-adhoc.20260101000000'
  : '1.4.326'
/** Always later than JIT_VERSION: a fixed one silently became the version under test. */
export const NEXT_VERSION = JIT_VERSION.replace(/\d+$/, (n) => String(Number(n) + 1))
const assets = process.env.ORCA_PROOF_ASSETS ?? ''
export const report: Record<string, unknown> = {}
export const fallbacks: string[] = []
export const profile = { version: JIT_VERSION, userData: '' }
export const requests: string[] = []

const quitCleanups: (() => void)[] = []
export function quitApp(): void {
  for (const cleanup of quitCleanups.splice(0)) {
    cleanup()
  }
}

const appProcess = {
  resourcesPath,
  type: 'browser',
  getSystemVersion: () => run('/usr/bin/sw_vers', ['-productVersion'])
}
for (const [key, value] of Object.entries(appProcess)) {
  const present: unknown = Reflect.get(process, key)
  // The released binary in Node mode already has its own, read-only.
  if (present !== value && typeof present !== 'function' && !Reflect.set(process, key, value)) {
    throw new Error(`process.${key} is ${String(present)}, wanted ${String(value)}`)
  }
}
setAppEnvironment({
  getPath: (name) => (name === 'userData' ? profile.userData : homedir()),
  getAppPath: () => join(resourcesPath, 'app.asar'),
  getVersion: () => profile.version,
  isPackaged: () => true,
  onWillQuit: (cleanup) => void quitCleanups.push(cleanup),
  exit: (code) => process.exit(code),
  getAppMetrics: () => []
})
setBunAotFallbackObserver((role, reason) => fallbacks.push(`${role}:${reason}`))
setBunAotReadyObserver((role) => console.log(`[proof] bun ready: ${role}`))

/** Stands in for the GitHub release; `asset` picks which build of the helper it holds. */
export async function publishAsset(asset: string): Promise<void> {
  const server = createServer((request, response) => {
    const path = join(assets, request.url ?? '')
    requests.push(request.url ?? '')
    if (existsSync(path)) {
      createReadStream(path).pipe(response)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP server has a port.
  const { port } = server.address() as AddressInfo
  process.env.ORCA_DAEMON_JIT_RUNTIME_URL = `http://127.0.0.1:${port}/${asset}/orca-daemon-runtime-darwin-${process.arch}.zst`
}

export async function fetchJitHelper(asset: string, version = JIT_VERSION): Promise<void> {
  await publishAsset(asset)
  await installMacDaemonJitCopy(getMacDaemonBundleRoot(profile.userData), {
    url: daemonJitDownloadUrl(version),
    appVersion: version,
    signal: new AbortController().signal,
    isWanted: () => true
  })
}

export function freshProfile(name: string): void {
  profile.userData = join(
    process.env.RUNNER_TEMP ?? '/tmp',
    `orca-proof-${name}-${randomBytes(3).toString('hex')}`
  )
  mkdirSync(profile.userData, { recursive: true, mode: 0o700 })
}

/** Separates a helper's one-time copy, which is slow on Intel runners, from what is being proved. */
export async function prepareCopy(runtime: Runtime): Promise<void> {
  const root = getMacDaemonBundleRoot(profile.userData)
  if (runtime === 'bun-jit') {
    await fetchJitHelper('good')
    check(await findReadyMacDaemonJitCopy(root, JIT_VERSION), 'the fetched JIT helper is ready')
    return
  }
  await materializeMacDaemonBundle(root, AbortSignal.timeout(90_000))
}

/** A helper that broke after passing its self-check, so the launcher still trusts it. */
export async function plantBrokenJitCopy(kind: 'exits' | 'hangs'): Promise<void> {
  const directory = join(getMacDaemonBundleRoot(profile.userData), 'terminal-host-broken')
  rmSync(directory, { recursive: true, force: true })
  const { execPath, requiredPath } = describeMacDaemonCopy(directory, 'bun-jit')
  mkdirSync(join(execPath, '..'), { recursive: true })
  writeFileSync(
    execPath,
    kind === 'exits'
      ? '#!/bin/sh\nexit 1\n'
      : '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n'
  )
  chmodSync(execPath, 0o755)
  writeFileSync(requiredPath, '')
  await recordMacDaemonJitReady(directory, profile.version)
}

export function selectRuntime(runtime: Runtime): void {
  setStagedBunAotHelperResolver((helper) =>
    runtime === 'bun-jit' && helper !== 'macos-daemon' ? '/selected' : null
  )
}

export async function launch(options = {}): Promise<{ session: Session; readyMs: number }> {
  const dir = getDaemonRuntimeDir()
  const launcher = createOutOfProcessLauncher(dir, { macosLoginSessionWatch: true, ...options })
  const startedAt = performance.now()
  const handle = await launcher({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir),
    pidPath: getDaemonPidPath(dir)
  })
  const readyMs = Math.round(performance.now() - startedAt)
  const session = new Session(handle)
  await session.client.ensureConnected()
  return { session, readyMs }
}

export async function stop(session: Session): Promise<void> {
  const { pid } = session
  await session.client.request('shutdown', { killSessions: true }).catch(() => {})
  session.release()
  for (let i = 0; i < 100 && isAlive(pid); i++) {
    await delay(100)
  }
  check(!isAlive(pid), `daemon ${pid} exits on shutdown`)
}

export async function proveIdentity(session: Session, runtime: Runtime): Promise<void> {
  const { pid } = session
  const isExpected = runtimeOf(pid) === runtime
  if (!isExpected) {
    const ready = await listReadyMacDaemonJitCopies(getMacDaemonBundleRoot(profile.userData))
    console.error(
      `[proof] ${pid} is: ${commandLine(pid)}`,
      JSON.stringify({ selected: resolveDaemonJitRuntimePath(), ready, fallbacks })
    )
  }
  check(isExpected, `the launchd daemon runs on ${runtime}`)
  check(getLastMacDaemonForkReason() === null, 'the launch did not fall back to a fork')
  check(launchdService(pid).startsWith('com.stablyai.orca.terminal.'), 'launchd owns the daemon')
  const daemon = codeIdentity(pid)
  const app = codeIdentity(process.pid)
  check(
    daemon.identifier === 'com.stablyai.orca',
    'the live process is signed as com.stablyai.orca'
  )
  check(
    app.requirement && daemon.requirement === app.requirement,
    "it has the app's designated requirement"
  )
  check(
    daemon.executable?.startsWith(getMacDaemonBundleRoot(profile.userData)),
    'it runs from the userData copy'
  )
  check(
    uuidOf(daemon.executable) === uuidOf(app.executable),
    "its executable carries the app's Local Network UUID"
  )
  check(
    session.client.getDaemonIdentity()?.providerSpawn === true,
    'it offers to host chat providers'
  )
  report[`${runtime}Identity`] = {
    ...daemon,
    uuid: uuidOf(daemon.executable),
    command: commandLine(pid)
  }
}
