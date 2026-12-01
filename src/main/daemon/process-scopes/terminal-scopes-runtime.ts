import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DAEMON_SCOPE_PREFIX, userManagerEnv } from './daemon-cgroup-scope'
import { warnWhenRealtimeTimeoutIsZero } from './daemon-rttime-limit'
import { setPtyActiveProcessLimit } from '../../windows/windows-pty-job'
import {
  findExecutableOnPath,
  resolveTerminalScopes,
  terminalLaunchId,
  terminalSliceName,
  type TerminalScopeRuntime
} from './terminal-scopes'
import type { PtyProcessCeilingState } from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

type DaemonLog = (event: string, details?: Record<string, unknown>) => void

let active: { scopes: TerminalScopeRuntime; log: DaemonLog } | null = null
let scopeCounter = 0

export function initializeTerminalScopes(
  daemonScope: string | null,
  log: DaemonLog
): PtyProcessCeilingState {
  const resolved = resolveTerminalScopes({
    env: process.env,
    platform: process.platform,
    daemonScope,
    setWindowsLimit: setPtyActiveProcessLimit
  })
  active = 'on' in resolved.scopes ? { scopes: resolved.scopes.on, log } : null
  // No ManagedOOMPreference on the daemon scope: uresourced <0.5.5 loops on its xattr rewrites and wedges systemd --user.
  if (process.platform === 'linux') {
    log(
      'terminal-scopes',
      'on' in resolved.scopes
        ? { slice: resolved.scopes.on.slice, properties: resolved.scopes.on.properties }
        : resolved.scopes
    )
  }
  if (resolved.memory) {
    // Report requested limits even on hosts that cannot enforce them.
    log('terminal-memory-limits', { platform: process.platform, ...resolved.memory })
  }
  warnWhenRealtimeTimeoutIsZero(log)
  return resolved.ceiling
}

/** Match Orca’s exact wrapper paths so an unrelated user systemd-run is not hidden. */
export function isTerminalScopeWrapper(processName: string): boolean {
  return (
    active !== null &&
    (processName === active.scopes.systemdRun || processName === active.scopes.envBinary)
  )
}

const SESSION_KEYS = ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'] as const

type ScopedLaunch = { file: string; args: string[]; env: Record<string, string> }

/** Reach the verified user manager, then restore the caller's session variables inside the new scope. */
function launchInTerminalSlice(
  scopes: Pick<TerminalScopeRuntime, 'slice' | 'systemdRun' | 'envBinary'>,
  scopeArgs: string[],
  file: string,
  args: string[],
  env: Record<string, string>
): ScopedLaunch {
  const managerEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(userManagerEnv(env))) {
    if (typeof value === 'string' && key !== 'DBUS_SESSION_BUS_ADDRESS') {
      managerEnv[key] = value
    }
  }
  const unsets: string[] = []
  const sets: string[] = []
  for (const key of SESSION_KEYS) {
    if (env[key] !== managerEnv[key]) {
      if (env[key] === undefined) {
        unsets.push('-u', key)
      } else {
        sets.push(`${key}=${env[key]}`)
      }
    }
  }
  return {
    file: scopes.systemdRun,
    args: [
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      `--slice=${scopes.slice}`,
      ...scopeArgs,
      '--',
      ...(unsets.length + sets.length > 0 ? [scopes.envBinary, ...unsets, ...sets] : []),
      file,
      ...args
    ],
    env: managerEnv
  }
}

/** systemd-run would recreate a stopped slice without its original binding or limits. */
function liveScopes(sliceExists: (path: string) => boolean): TerminalScopeRuntime | null {
  if (active && !sliceExists(active.scopes.sliceCgroupPath)) {
    active.log('terminal-scopes-slice-lost', {
      message: 'terminal scope slice lost; later terminals stay in the daemon scope'
    })
    active = null
  }
  return active?.scopes ?? null
}

export function wrapPtySpawnInTerminalScope(
  file: string,
  args: string[],
  env: Record<string, string>,
  sliceExists: (path: string) => boolean = existsSync
): ScopedLaunch {
  const scopes = liveScopes(sliceExists)
  if (!scopes) {
    return { file, args, env }
  }
  scopeCounter += 1
  return launchInTerminalSlice(
    scopes,
    [
      `--unit=orca_pty_${scopes.launchId}_${scopeCounter}.scope`,
      ...scopes.properties.map((property) => `--property=${property}`)
    ],
    file,
    args,
    env
  )
}

type ProviderOwnerSliceDeps = {
  platform?: NodeJS.Platform
  /** The daemon's own scope unit, from its pid record; only the app process needs it. */
  daemonScopeUnit?: () => string | null
  sliceExists?: (path: string) => boolean
  findExecutable?: (name: string) => string | null
  uid?: number
}

/**
 * Puts a native provider owner (and the agent it starts) in the terminal slice on Linux, so a heavy
 * agent competes with terminals instead of the Orca app or daemon. The daemon reuses its verified
 * runtime; the app joins only a slice that already exists, so it never creates one without the
 * daemon's binding. Terminal limits (TasksMax, memory) stay terminal-only.
 */
export function wrapProviderOwnerInTerminalScope(
  file: string,
  args: string[],
  env: Record<string, string>,
  deps: ProviderOwnerSliceDeps = {}
): ScopedLaunch {
  if ((deps.platform ?? process.platform) !== 'linux') {
    return { file, args, env }
  }
  const sliceExists = deps.sliceExists ?? existsSync
  const scopes = active ? liveScopes(sliceExists) : appSideScopes(env, deps, sliceExists)
  if (!scopes) {
    return { file, args, env }
  }
  scopeCounter += 1
  return launchInTerminalSlice(
    scopes,
    [`--unit=orca_provider_${scopes.launchId}_${process.pid}_${scopeCounter}.scope`],
    file,
    args,
    env
  )
}

function appSideScopes(
  env: Record<string, string>,
  deps: ProviderOwnerSliceDeps,
  sliceExists: (path: string) => boolean
): Pick<TerminalScopeRuntime, 'slice' | 'systemdRun' | 'envBinary' | 'launchId'> | null {
  const uid = deps.uid ?? process.getuid?.()
  const unit = deps.daemonScopeUnit?.() ?? null
  if (uid === undefined || !unit?.startsWith(DAEMON_SCOPE_PREFIX) || !unit.endsWith('.scope')) {
    return null
  }
  const launchId = terminalLaunchId(unit)
  const slice = terminalSliceName(launchId)
  const managerRoot = `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service`
  if (!sliceExists(join(managerRoot, slice))) {
    return null
  }
  const find = deps.findExecutable ?? ((name: string) => findExecutableOnPath(name, env.PATH))
  const systemdRun = find('systemd-run')
  const envBinary = find('env')
  return systemdRun && envBinary ? { slice, systemdRun, envBinary, launchId } : null
}
