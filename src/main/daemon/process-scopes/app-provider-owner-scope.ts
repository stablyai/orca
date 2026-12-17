import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { access, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { DAEMON_SCOPE_UNIT_PREFIX } from './daemon-cgroup-scope'
import {
  findSystemFirstExecutableAsync,
  probeNoExpandEnvironmentAsync,
  terminalLaunchId,
  terminalSliceName,
  type TerminalScopeRuntime
} from './terminal-scopes'

const STANDALONE_SCOPE_PROBE_TIMEOUT_MS = 1_500

/** Top-level and unbound: an agent the app launched must not stop when the daemon does. */
export const APP_PROVIDER_SLICE = 'orca_agents.slice'

export type ProviderOwnerScopeRuntime = Pick<
  TerminalScopeRuntime,
  'slice' | 'systemdRun' | 'envBinary' | 'noExpandEnvironment' | 'launchId'
> & {
  managerRuntimeDir: string | null
  sliceCgroupPath?: string
}

async function isSocket(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isSocket()
  } catch {
    return false
  }
}

async function resolveManagerRuntimeDirAsync(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null,
  allowBusOnly = false
): Promise<string | null> {
  const dirs = [canonicalDir, env.XDG_RUNTIME_DIR]
  for (const dir of dirs) {
    if (dir && (await isSocket(join(dir, 'systemd', 'private')))) {
      return dir
    }
  }
  // A session bus alone may not support systemd-run. Only the standalone probe verifies it.
  if (allowBusOnly) {
    for (const dir of dirs) {
      if (dir && (await isSocket(join(dir, 'bus')))) {
        return dir
      }
    }
  }
  return null
}

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export type AppProviderScopeDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  uid?: number
  canonicalRuntimeDir?: string | null
  readDaemonScopeUnit: () => Promise<string | null>
  sliceExists?: (path: string) => Promise<boolean>
  findExecutable?: (name: string) => Promise<string | null>
  supportsNoExpandEnvironment?: (systemdRun: string) => Promise<boolean | null>
  resolveManagerRuntimeDir?: (
    env: NodeJS.ProcessEnv,
    canonicalDir: string | null
  ) => Promise<string | null>
}

/**
 * Resolves the app-side Linux provider owner scope asynchronously (zero main-thread blocking).
 * Only activates once the daemon's terminal slice exists, proving this user manager accepts scopes.
 */
export async function resolveAppProviderOwnerScope(
  deps: AppProviderScopeDeps
): Promise<ProviderOwnerScopeRuntime | null> {
  if ((deps.platform ?? process.platform) !== 'linux') {
    return null
  }
  const uid = deps.uid ?? process.getuid?.()
  const unit = await deps.readDaemonScopeUnit()
  if (
    uid === undefined ||
    !unit?.startsWith(DAEMON_SCOPE_UNIT_PREFIX) ||
    !unit.endsWith('.scope')
  ) {
    return null
  }
  const launchId = terminalLaunchId(unit)
  const managerRoot = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`
  const sliceExists = deps.sliceExists ?? pathExistsAsync
  if (!(await sliceExists(posix.join(managerRoot, terminalSliceName(launchId))))) {
    return null
  }
  const env = deps.env ?? process.env
  const find =
    deps.findExecutable ?? ((name: string) => findSystemFirstExecutableAsync(name, env.PATH))
  const [systemdRun, envBinary] = await Promise.all([find('systemd-run'), find('env')])
  if (!systemdRun || !envBinary) {
    return null
  }
  const canonicalDir =
    deps.canonicalRuntimeDir !== undefined ? deps.canonicalRuntimeDir : `/run/user/${uid}`
  const resolveRuntimeDir = deps.resolveManagerRuntimeDir ?? resolveManagerRuntimeDirAsync
  const [noExpandEnvironment, managerRuntimeDir] = await Promise.all([
    deps.supportsNoExpandEnvironment
      ? deps.supportsNoExpandEnvironment(systemdRun)
      : probeNoExpandEnvironmentAsync(systemdRun, undefined, env).then((res) => res.supported),
    resolveRuntimeDir(env, canonicalDir)
  ])
  if (noExpandEnvironment === null) {
    return null
  }
  return {
    slice: APP_PROVIDER_SLICE,
    systemdRun,
    envBinary,
    noExpandEnvironment,
    managerRuntimeDir,
    launchId
  }
}

export type StandaloneAppProviderScopeDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  uid?: number
  pid?: number
  canonicalRuntimeDir?: string | null
  pathExists?: (path: string) => Promise<boolean>
  findExecutable?: (name: string) => Promise<string | null>
  supportsNoExpandEnvironment?: (systemdRun: string) => Promise<boolean | null>
  resolveManagerRuntimeDir?: (
    env: NodeJS.ProcessEnv,
    canonicalDir: string | null
  ) => Promise<string | null>
  runScopeProbe?: (
    systemdRun: string,
    args: string[],
    env: NodeJS.ProcessEnv
  ) => Promise<Pick<ProcessResult, 'code' | 'timedOut'>>
}

/**
 * Resolves the unbound app-side provider scope without waiting for `orcad` to launch,
 * verifying via an async transient scope probe that the user manager accepts scopes.
 */
export async function resolveStandaloneAppProviderOwnerScope(
  deps: StandaloneAppProviderScopeDeps = {}
): Promise<ProviderOwnerScopeRuntime | null> {
  if ((deps.platform ?? process.platform) !== 'linux') {
    return null
  }
  const uid = deps.uid ?? process.getuid?.()
  if (uid === undefined) {
    return null
  }
  const checkExists = deps.pathExists ?? pathExistsAsync
  const managerRoot = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`
  const [unifiedCgroup, hasManagerRoot] = await Promise.all([
    checkExists('/sys/fs/cgroup/cgroup.controllers'),
    checkExists(managerRoot)
  ])
  if (!unifiedCgroup || !hasManagerRoot) {
    return null
  }
  const env = deps.env ?? process.env
  const find =
    deps.findExecutable ?? ((name: string) => findSystemFirstExecutableAsync(name, env.PATH))
  const canonicalDir =
    deps.canonicalRuntimeDir !== undefined ? deps.canonicalRuntimeDir : `/run/user/${uid}`
  const [systemdRun, envBinary, trueBinary, managerRuntimeDir] = await Promise.all([
    find('systemd-run'),
    find('env'),
    find('true'),
    deps.resolveManagerRuntimeDir
      ? deps.resolveManagerRuntimeDir(env, canonicalDir)
      : resolveManagerRuntimeDirAsync(env, canonicalDir, true)
  ])
  if (!systemdRun || !envBinary || !trueBinary || !managerRuntimeDir) {
    return null
  }
  const noExpandEnvironment = deps.supportsNoExpandEnvironment
    ? await deps.supportsNoExpandEnvironment(systemdRun)
    : (await probeNoExpandEnvironmentAsync(systemdRun, undefined, env)).supported
  if (noExpandEnvironment === null) {
    return null
  }
  const pid = deps.pid ?? process.pid
  const probeEnv: NodeJS.ProcessEnv = { ...env, XDG_RUNTIME_DIR: managerRuntimeDir }
  delete probeEnv.DBUS_SESSION_BUS_ADDRESS
  const probeArgs = [
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    ...(noExpandEnvironment ? ['--expand-environment=no'] : []),
    `--slice=${APP_PROVIDER_SLICE}`,
    `--unit=orca_provider_probe_${pid}.scope`,
    '--',
    trueBinary
  ]
  try {
    const probe = deps.runScopeProbe
      ? await deps.runScopeProbe(systemdRun, probeArgs, probeEnv)
      : await runProcess({
          program: systemdRun,
          args: probeArgs,
          env: probeEnv,
          stdio: 'ignore',
          timeoutMs: STANDALONE_SCOPE_PROBE_TIMEOUT_MS
        })
    if (probe.code !== 0 || probe.timedOut) {
      return null
    }
  } catch {
    return null
  }
  return {
    slice: APP_PROVIDER_SLICE,
    systemdRun,
    envBinary,
    noExpandEnvironment,
    managerRuntimeDir,
    launchId: `app_${pid}`
  }
}

let cachedAppProviderScope: ProviderOwnerScopeRuntime | null = null
let standaloneScopeProbeInFlight: Promise<ProviderOwnerScopeRuntime | null> | null = null

export function getCachedAppProviderOwnerScope(): ProviderOwnerScopeRuntime | null {
  return cachedAppProviderScope
}

let initialScopeProbe: Promise<void> | null | undefined

// A direct provider can beat the startup decision. Only its owner needs to wait.
export function prepareAppProviderOwnerScope(): Promise<void> | null {
  return initialScopeProbe === undefined ? initializeAppProviderOwnerScope(null) : initialScopeProbe
}

export function initializeAppProviderOwnerScope(pidPath: string | null): Promise<void> {
  const probe = populateAppProviderOwnerScope(pidPath)
  if (initialScopeProbe !== undefined) {
    return probe
  }
  initialScopeProbe = probe.finally(() => {
    initialScopeProbe = null
  })
  return initialScopeProbe
}

/** Populate the cached app-side provider scope asynchronously; a failed standalone probe never clobbers a valid daemon scope. */
async function populateAppProviderOwnerScope(pidPath: string | null): Promise<void> {
  if (pidPath) {
    const daemonBacked = await resolveAppProviderOwnerScope({
      readDaemonScopeUnit: async () => (await readDaemonPidRecordAsync(pidPath))?.cgroupUnit ?? null
    })
    if (daemonBacked?.managerRuntimeDir) {
      cachedAppProviderScope = daemonBacked
      return
    }
  }
  if (cachedAppProviderScope) {
    return
  }
  standaloneScopeProbeInFlight ??= resolveStandaloneAppProviderOwnerScope().finally(() => {
    standaloneScopeProbeInFlight = null
  })
  const standalone = await standaloneScopeProbeInFlight
  if (standalone && !cachedAppProviderScope) {
    cachedAppProviderScope = standalone
  }
}
