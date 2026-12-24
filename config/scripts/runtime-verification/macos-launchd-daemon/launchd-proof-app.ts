// Stands in for Orca's main process around the real daemon launcher.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  getMacDaemonBundleRoot,
  materializeMacDaemonBundle
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import {
  findReadyBunDaemonBundle,
  prepareBunDaemonBundle
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-preparation'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../../../../src/main/daemon/launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import {
  setBunAotFallbackObserver,
  setBunAotReadyObserver
} from '../../../../src/main/runtime/bun-aot-runtime-health'
import { setAppEnvironment } from '../../../../src/shared/app-lifecycle/app-environment'
import { setStagedBunAotHelperResolver } from '../../../../src/shared/runtime/desktop-bun-aot-runtime'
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
export const jitPath = join(resourcesPath, 'runtime', 'bun-aot', 'orca-daemon-runtime')
export const report: Record<string, unknown> = {}
export const fallbacks: string[] = []
export const profile = { version: '1.0.0', userData: '' }

Object.assign(process, {
  resourcesPath,
  type: 'browser',
  getSystemVersion: () => run('/usr/bin/sw_vers', ['-productVersion'])
})
setAppEnvironment({
  getPath: (name) => (name === 'userData' ? profile.userData : homedir()),
  getAppPath: () => join(resourcesPath, 'app.asar'),
  getVersion: () => profile.version,
  isPackaged: () => true,
  onWillQuit: () => {},
  exit: (code) => process.exit(code),
  getAppMetrics: () => []
})
setBunAotFallbackObserver((role, reason) => fallbacks.push(`${role}:${reason}`))
setBunAotReadyObserver((role) => console.log(`[proof] bun ready: ${role}`))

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
    await prepareBunDaemonBundle(root)
    check(await findReadyBunDaemonBundle(root), 'the Bun copy is ready')
    return
  }
  await materializeMacDaemonBundle(root, AbortSignal.timeout(90_000), 'daemon-entry.js', runtime)
}

/** Publishes a broken executable where the Bun copy belongs, so the launcher reuses it. */
export function plantBrokenBunCopy(kind: 'exits' | 'hangs'): void {
  const source = join(resourcesPath, 'runtime', 'bun-aot', 'Orca Agents.app')
  const details = execFileSync('/bin/sh', ['-c', `/usr/bin/codesign -dvvv "${source}" 2>&1`], {
    encoding: 'utf8'
  })
  const cdhash = /^CDHash=(.*)$/m.exec(details)?.[1]
  const macos = join(
    getMacDaemonBundleRoot(profile.userData),
    `terminal-host-${cdhash}`,
    'app.noindex/Orca Agents.app/Contents/MacOS'
  )
  mkdirSync(macos, { recursive: true })
  writeFileSync(
    join(macos, 'Orca Agents'),
    kind === 'exits'
      ? '#!/bin/sh\nexit 1\n'
      : '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n',
    { mode: 0o755 }
  )
  writeFileSync(join(macos, 'orca-terminal-host'), '')
  const { ino, size, mtimeMs } = statSync(jitPath)
  writeFileSync(join(macos, '../../../../checked-against'), `${ino}-${size}-${mtimeMs}`)
}

export function selectRuntime(runtime: Runtime): void {
  setStagedBunAotHelperResolver(() => (runtime === 'bun-jit' ? jitPath : null))
}

export async function launch(): Promise<{ session: Session; readyMs: number }> {
  const dir = getDaemonRuntimeDir()
  const launcher = createOutOfProcessLauncher(dir, { macosLoginSessionWatch: true })
  const startedAt = performance.now()
  const handle = await launcher(
    getDaemonSocketPath(dir),
    getDaemonTokenPath(dir),
    getDaemonPidPath(dir)
  )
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
  check(runtimeOf(pid) === runtime, `the launchd daemon runs on ${runtime}`)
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
