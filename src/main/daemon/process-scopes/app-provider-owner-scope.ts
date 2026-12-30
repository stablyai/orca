import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { access, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { join, posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { DAEMON_SCOPE_UNIT_PREFIX } from './daemon-cgroup-scope'
import {
  findSystemFirstExecutableAsync,
  OOM_CONTINUE_PROPERTY,
  probeNoExpandEnvironmentAsync,
  terminalLaunchId,
  terminalSliceName,
  type TerminalScopeRuntime
} from './terminal-scopes'

const STANDALONE_SCOPE_PROBE_TIMEOUT_MS = 1_500
let probeSequence = 0

/** Top-level and unbound: an agent the app launched must not stop when the daemon does. */
export const APP_PROVIDER_SLICE = 'orca_agents.slice'

export type ProviderOwnerScopeRuntime = Pick<
  TerminalScopeRuntime,
  'slice' | 'systemdRun' | 'envBinary' | 'noExpandEnvironment' | 'launchId'
> & {
  managerRuntimeDir: string | null
  sliceCgroupPath?: string
  /** This user manager accepted `OOMPolicy=continue` on a scope. */
  oomContinue: boolean
}

async function isSocket(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isSocket()
  } catch {
    return false
  }
}

async function sharedManagerDir(dir: string | null): Promise<string | null> {
  if (!dir || !(await isSocket(join(dir, 'bus')))) {
    return null
  }
  // Socket files can outlive the manager that created the daemon slice.
  return new Promise((resolve) => {
    const socket = connect(join(dir, 'systemd', 'private'))
    const finish = (result: string | null): void => {
      socket.destroy()
      resolve(result)
    }
    socket.once('connect', () => finish(dir))
    socket.once('error', () => finish(null))
    socket.setTimeout(STANDALONE_SCOPE_PROBE_TIMEOUT_MS, () => finish(null))
  })
}

export async function resolveStandaloneRuntimeDir(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null,
  allowPrivateSocket: boolean
): Promise<string | null> {
  for (const dir of new Set([canonicalDir, env.XDG_RUNTIME_DIR])) {
    if (!dir) {
      continue
    }
    // Keep deferred desktop launches independent of private-only managers.
    if (
      (await isSocket(join(dir, 'bus'))) ||
      (allowPrivateSocket && (await isSocket(join(dir, 'systemd', 'private'))))
    ) {
      return dir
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
  deps: AppProviderScopeDeps & StandaloneAppProviderScopeDeps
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
  const canonicalDir =
    deps.canonicalRuntimeDir !== undefined ? deps.canonicalRuntimeDir : `/run/user/${uid}`
  // The daemon slice cannot prove a different XDG runtime directory accepts scopes.
  const [systemdRun, envBinary, managerRuntimeDir] = await Promise.all([
    find('systemd-run'),
    find('env'),
    deps.resolveManagerRuntimeDir
      ? deps.resolveManagerRuntimeDir(env, canonicalDir)
      : sharedManagerDir(canonicalDir)
  ])
  if (!systemdRun || !envBinary || !managerRuntimeDir) {
    return null
  }
  const noExpandEnvironment = deps.supportsNoExpandEnvironment
    ? await deps.supportsNoExpandEnvironment(systemdRun)
    : (await probeNoExpandEnvironmentAsync(systemdRun, undefined, env)).supported
  if (noExpandEnvironment === null) {
    return null
  }
  // The daemon slice proves scopes work, not which properties they accept.
  const known =
    cachedAppProviderScope?.managerRuntimeDir === managerRuntimeDir ? cachedAppProviderScope : null
  const probed = known?.oomContinue
    ? known
    : await resolveStandaloneAppProviderOwnerScope({
        ...deps,
        canonicalRuntimeDir: null,
        resolveManagerRuntimeDir: async () => managerRuntimeDir,
        supportsNoExpandEnvironment: async () => noExpandEnvironment
      })
  return {
    slice: APP_PROVIDER_SLICE,
    systemdRun,
    envBinary,
    noExpandEnvironment,
    managerRuntimeDir,
    launchId,
    oomContinue: probed?.oomContinue ?? false
  }
}

export type StandaloneAppProviderScopeDeps = Omit<
  AppProviderScopeDeps,
  'readDaemonScopeUnit' | 'sliceExists'
> & {
  allowPrivateSocket?: boolean
  pid?: number
  pathExists?: (path: string) => Promise<boolean>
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
      : resolveStandaloneRuntimeDir(env, canonicalDir, deps.allowPrivateSocket === true)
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
  const probeArgs = (oomContinue: boolean) => [
    '--user',
    '--scope',
    '--quiet',
    '--collect',
    ...(noExpandEnvironment ? ['--expand-environment=no'] : []),
    `--slice=${APP_PROVIDER_SLICE}`,
    `--unit=orca_provider_probe_${pid}_${++probeSequence}.scope`,
    ...(oomContinue ? [`--property=${OOM_CONTINUE_PROPERTY}`] : []),
    '--',
    trueBinary
  ]
  const probeScope = async (dir: string): Promise<{ oomContinue: boolean } | null> => {
    const probeEnv: NodeJS.ProcessEnv = { ...env, XDG_RUNTIME_DIR: dir }
    delete probeEnv.DBUS_SESSION_BUS_ADDRESS
    try {
      const run = (oomContinue: boolean) =>
        deps.runScopeProbe
          ? deps.runScopeProbe(systemdRun, probeArgs(oomContinue), probeEnv)
          : runProcess({
              program: systemdRun,
              args: probeArgs(oomContinue),
              env: probeEnv,
              stdio: 'ignore',
              timeoutMs: STANDALONE_SCOPE_PROBE_TIMEOUT_MS
            })
      let oomContinue = true
      let retried = false
      for (;;) {
        const probe = await run(oomContinue)
        if (probe.timedOut && !retried) {
          // A transient manager timeout must not disable isolation for the rest of the app lifetime.
          retried = true
        } else if (!probe.timedOut && probe.code !== 0 && oomContinue) {
          // An unsupported property fails the whole launch; check scopes without it.
          oomContinue = false
        } else {
          return probe.code === 0 && !probe.timedOut ? { oomContinue } : null
        }
      }
    } catch {
      return null
    }
  }
  let verifiedDir = managerRuntimeDir
  let accepted = await probeScope(managerRuntimeDir)
  if (!accepted) {
    if (
      managerRuntimeDir !== canonicalDir ||
      !env.XDG_RUNTIME_DIR ||
      env.XDG_RUNTIME_DIR === canonicalDir
    ) {
      return null
    }
    const alternate = await resolveStandaloneRuntimeDir(env, null, deps.allowPrivateSocket === true)
    accepted = alternate ? await probeScope(alternate) : null
    if (!alternate || !accepted) {
      return null
    }
    verifiedDir = alternate
  }
  return {
    slice: APP_PROVIDER_SLICE,
    systemdRun,
    envBinary,
    noExpandEnvironment,
    managerRuntimeDir: verifiedDir,
    launchId: `app_${pid}`,
    oomContinue: accepted.oomContinue
  }
}

let cachedAppProviderScope: ProviderOwnerScopeRuntime | null = null
let standaloneScopeProbeInFlight: Promise<ProviderOwnerScopeRuntime | null> | null = null

export function getCachedAppProviderOwnerScope(): ProviderOwnerScopeRuntime | null {
  return cachedAppProviderScope
}

let daemonSlicePresent = false
let initialScopeProbe: Promise<void> | null | undefined

// A direct provider can beat the startup decision. Only its owner needs to wait.
export function prepareAppProviderOwnerScope(): Promise<void> | null {
  return initialScopeProbe === undefined ? initializeAppProviderOwnerScope(null) : initialScopeProbe
}

export function canProbeProviderRuntimeDir(): boolean {
  return daemonSlicePresent && !cachedAppProviderScope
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

/** Overlapping probes can finish in any order; a timed-out one must not hide the same manager's acceptance. */
function cacheAppProviderScope(
  scope: ProviderOwnerScopeRuntime,
  other: ProviderOwnerScopeRuntime | null
): void {
  const otherAccepted = other?.managerRuntimeDir === scope.managerRuntimeDir && other.oomContinue
  cachedAppProviderScope = { ...scope, oomContinue: scope.oomContinue || otherAccepted }
}

/** Populate the cached app-side provider scope asynchronously; a failed standalone probe never clobbers a valid daemon scope. */
async function populateAppProviderOwnerScope(pidPath: string | null): Promise<void> {
  if (pidPath) {
    daemonSlicePresent = false
    const daemonBacked = await resolveAppProviderOwnerScope({
      readDaemonScopeUnit: async () =>
        (await readDaemonPidRecordAsync(pidPath))?.cgroupUnit ?? null,
      sliceExists: async (path) => {
        daemonSlicePresent = await pathExistsAsync(path)
        return daemonSlicePresent
      }
    })
    if (daemonBacked) {
      cacheAppProviderScope(daemonBacked, cachedAppProviderScope)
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
  if (standalone) {
    cacheAppProviderScope(cachedAppProviderScope ?? standalone, standalone)
  }
}
