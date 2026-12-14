import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { readDaemonPidRecordAsync } from '../endpoint/identity/daemon-endpoint-incarnation'
import { isTerminalHostScopeUnit } from './terminal-host-scope'
import { warnWhenRealtimeTimeoutIsZero } from './daemon-rttime-limit'
import { setPtyActiveProcessLimit } from '../../windows/windows-pty-job'
import {
  resolveAppProviderOwnerScope,
  type ProviderOwnerScopeRuntime
} from './app-provider-owner-scope'
import {
  ensureBoundTerminalSliceAsync,
  resolveTerminalScopes,
  sanitizeTerminalScopeId,
  terminalSliceName,
  type TerminalScopeAsyncRunner,
  type TerminalScopeRuntime
} from './terminal-scopes'
import type { PtyProcessCeilingState } from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

export {
  APP_PROVIDER_SLICE,
  resolveAppProviderOwnerScope,
  type AppProviderScopeDeps,
  type ProviderOwnerScopeRuntime
} from './app-provider-owner-scope'

type DaemonLog = (event: string, details?: Record<string, unknown>) => void

type HostSliceTarget =
  | {
      kind: 'slice'
      hostScope: string
      slice: string
      sliceCgroupPath: string
      sliceObserved: boolean
    }
  | { kind: 'unscoped'; hostScope: string }

let active: {
  scopes: TerminalScopeRuntime
  log: DaemonLog
  sliceExists: (path: string) => boolean
} | null = null
let appProviderScope: ProviderOwnerScopeRuntime | null = null
let hostTarget: HostSliceTarget | null = null
let hostTargetEpoch = 0
let scopeCounter = 0

export function initializeTerminalScopes(
  daemonScope: string | null,
  log: DaemonLog
): PtyProcessCeilingState {
  hostTarget = null
  hostTargetEpoch += 1
  const resolved = resolveTerminalScopes({
    env: process.env,
    platform: process.platform,
    daemonScope,
    setWindowsLimit: setPtyActiveProcessLimit
  })
  active =
    'on' in resolved.scopes ? { scopes: resolved.scopes.on, log, sliceExists: existsSync } : null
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

/** Point new terminals at a slice bound to the controlled host scope, or leave them unscoped on failure. */
export async function setTerminalScopeHost(
  hostScope: string | null,
  deps?: { run?: TerminalScopeAsyncRunner }
): Promise<void> {
  if (!active || !hostScope || !isTerminalHostScopeUnit(hostScope)) {
    hostTargetEpoch += 1
    hostTarget = null
    return
  }
  if (hostTarget?.kind === 'slice' && hostTarget.hostScope === hostScope) {
    return
  }
  const currentActive = active
  const epoch = ++hostTargetEpoch
  const hostId = sanitizeTerminalScopeId(basename(hostScope, '.scope'))
  const slice = terminalSliceName(hostId)
  const sliceCgroupPath = join(dirname(currentActive.scopes.sliceCgroupPath), slice)
  const ensured = await ensureBoundTerminalSliceAsync(
    slice,
    hostScope,
    currentActive.scopes.managerEnv,
    deps?.run
  )
  // Discard stale results if another host change or scope reset occurred while systemd was answering.
  if (epoch !== hostTargetEpoch || active !== currentActive) {
    return
  }
  if (!ensured.ok) {
    hostTarget = { kind: 'unscoped', hostScope }
    currentActive.log('terminal-scopes-slice-lost', {
      hostScope,
      slice,
      ...(ensured.timedOut ? { timedOut: true } : {}),
      message: 'host terminal slice unavailable; later terminals stay in the host scope'
    })
    return
  }
  hostTarget = {
    kind: 'slice',
    hostScope,
    slice,
    sliceCgroupPath,
    sliceObserved: false
  }
  currentActive.log('terminal-scopes-host-slice', {
    hostScope,
    slice,
    reused: !ensured.created
  })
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
  scopes: Pick<
    ProviderOwnerScopeRuntime,
    'slice' | 'systemdRun' | 'envBinary' | 'noExpandEnvironment' | 'managerRuntimeDir'
  >,
  scopeArgs: string[],
  file: string,
  args: string[],
  env: Record<string, string>
): ScopedLaunch {
  const managerEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (key !== 'DBUS_SESSION_BUS_ADDRESS') {
      managerEnv[key] = value
    }
  }
  if (scopes.managerRuntimeDir) {
    managerEnv.XDG_RUNTIME_DIR = scopes.managerRuntimeDir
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
  const needsEnv = unsets.length + sets.length > 0
  // POSIX env parses any operand containing `=` as VAR=VAL; exec via /bin/sh preserves PID.
  const commandArgs =
    needsEnv && file.includes('=')
      ? ['/bin/sh', '-c', 'exec "$@"', '_', file, ...args]
      : [file, ...args]
  return {
    file: scopes.systemdRun,
    args: [
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      ...(scopes.noExpandEnvironment ? ['--expand-environment=no'] : []),
      `--slice=${scopes.slice}`,
      ...scopeArgs,
      '--',
      ...(needsEnv ? [scopes.envBinary, ...unsets, ...sets] : []),
      ...commandArgs
    ],
    env: managerEnv
  }
}

/** Reach the verified user manager, then restore the shell’s session variables inside its terminal scope. */
export function wrapPtySpawnInTerminalScope(
  file: string,
  args: string[],
  env: Record<string, string>,
  sliceExists?: (path: string) => boolean
): ScopedLaunch {
  if (!active) {
    return { file, args, env }
  }
  const { scopes, log } = active
  const checkSliceExists = sliceExists ?? active.sliceExists
  let targetSlice: string
  if (hostTarget) {
    if (hostTarget.kind === 'unscoped') {
      return { file, args, env }
    }
    if (checkSliceExists(hostTarget.sliceCgroupPath)) {
      hostTarget.sliceObserved = true
    } else if (hostTarget.sliceObserved) {
      log('terminal-scopes-slice-lost', {
        hostScope: hostTarget.hostScope,
        slice: hostTarget.slice,
        message: 'host terminal scope slice lost; later terminals stay in the host scope'
      })
      hostTarget = { kind: 'unscoped', hostScope: hostTarget.hostScope }
      return { file, args, env }
    }
    targetSlice = hostTarget.slice
  } else {
    // systemd-run would recreate a stopped slice without its original binding or limits.
    if (!checkSliceExists(scopes.sliceCgroupPath)) {
      active = null
      log('terminal-scopes-slice-lost', {
        message: 'terminal scope slice lost; later terminals stay in the daemon scope'
      })
      return { file, args, env }
    }
    targetSlice = scopes.slice
  }
  scopeCounter += 1
  return launchInTerminalSlice(
    {
      ...scopes,
      slice: targetSlice,
      managerRuntimeDir: scopes.managerEnv.XDG_RUNTIME_DIR ?? null
    },
    [
      `--unit=orca_pty_${scopes.launchId}_${scopeCounter}.scope`,
      ...scopes.properties.map((property) => `--property=${property}`)
    ],
    file,
    args,
    env
  )
}

/** Populate the cached app-side provider scope after daemon startup without blocking Electron main. */
export async function initializeAppProviderOwnerScope(pidPath: string | null): Promise<void> {
  appProviderScope = await resolveAppProviderOwnerScope({
    readDaemonScopeUnit: async () => (await readDaemonPidRecordAsync(pidPath))?.cgroupUnit ?? null
  })
}

/**
 * Moves a native provider owner (and its agent) out of the Orca app's or daemon's cgroup on Linux,
 * so a heavy agent cannot starve Orca. The daemon reuses its terminal slice (its relayed agents end
 * with it anyway); the app uses an unbound slice, only once the daemon's terminal slice proves this
 * user manager accepts scopes. Terminal limits (TasksMax, memory) are not applied.
 */
export function wrapProviderOwnerInTerminalScope(
  file: string,
  args: string[],
  env: Record<string, string>,
  overrideScope?: ProviderOwnerScopeRuntime | null,
  sliceExists?: (path: string) => boolean
): ScopedLaunch {
  const fromActive = overrideScope === undefined && active !== null
  const scopes: ProviderOwnerScopeRuntime | null =
    overrideScope !== undefined
      ? overrideScope
      : active
        ? {
            ...active.scopes,
            managerRuntimeDir: active.scopes.managerEnv.XDG_RUNTIME_DIR ?? null
          }
        : appProviderScope
  if (!scopes) {
    return { file, args, env }
  }
  const checkSliceExists = sliceExists ?? (fromActive ? active?.sliceExists : undefined)
  // systemd-run would recreate a stopped bound slice without its original BindsTo binding.
  if (scopes.sliceCgroupPath && checkSliceExists && !checkSliceExists(scopes.sliceCgroupPath)) {
    if (fromActive && active) {
      const { log } = active
      active = null
      log('terminal-scopes-slice-lost', {
        message: 'terminal scope slice lost; later processes stay in the daemon scope'
      })
    }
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
