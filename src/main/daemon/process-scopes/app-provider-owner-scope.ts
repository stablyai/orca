import { access, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { DAEMON_SCOPE_UNIT_PREFIX } from './daemon-cgroup-scope'
import {
  findSystemFirstExecutableAsync,
  probeNoExpandEnvironmentAsync,
  terminalLaunchId,
  terminalSliceName,
  type TerminalScopeRuntime
} from './terminal-scopes'

/** Top-level and unbound: an agent the app launched must not stop when the daemon does. */
export const APP_PROVIDER_SLICE = 'orca_agents.slice'

export type ProviderOwnerScopeRuntime = Pick<
  TerminalScopeRuntime,
  'slice' | 'systemdRun' | 'envBinary' | 'noExpandEnvironment' | 'launchId'
> & {
  managerRuntimeDir: string | null
  sliceCgroupPath?: string
}

async function hasReachableBusAsync(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

async function resolveManagerRuntimeDirAsync(
  env: NodeJS.ProcessEnv,
  canonicalDir: string | null
): Promise<string | null> {
  if (canonicalDir && (await hasReachableBusAsync(canonicalDir))) {
    return canonicalDir
  }
  if (env.XDG_RUNTIME_DIR && (await hasReachableBusAsync(env.XDG_RUNTIME_DIR))) {
    return env.XDG_RUNTIME_DIR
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
