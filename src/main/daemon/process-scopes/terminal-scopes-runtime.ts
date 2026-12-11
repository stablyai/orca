import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { userManagerEnv } from './daemon-cgroup-scope'
import { isTerminalHostScopeUnit } from './terminal-host-scope'
import { warnWhenRealtimeTimeoutIsZero } from './daemon-rttime-limit'
import { setPtyActiveProcessLimit } from '../../windows/windows-pty-job'
import {
  ensureBoundTerminalSliceAsync,
  resolveTerminalScopes,
  sanitizeTerminalScopeId,
  terminalSliceName,
  type TerminalScopeAsyncRunner,
  type TerminalScopeRuntime
} from './terminal-scopes'
import type { PtyProcessCeilingState } from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'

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

let active: { scopes: TerminalScopeRuntime; log: DaemonLog } | null = null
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

/** Reach the verified user manager, then restore the shell’s session variables inside its terminal scope. */
export function wrapPtySpawnInTerminalScope(
  file: string,
  args: string[],
  env: Record<string, string>,
  sliceExists: (path: string) => boolean = existsSync
): { file: string; args: string[]; env: Record<string, string> } {
  if (!active) {
    return { file, args, env }
  }
  const { scopes, log } = active
  let targetSlice: string
  if (hostTarget) {
    if (hostTarget.kind === 'unscoped') {
      return { file, args, env }
    }
    if (sliceExists(hostTarget.sliceCgroupPath)) {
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
    if (!sliceExists(scopes.sliceCgroupPath)) {
      active = null
      log('terminal-scopes-slice-lost', {
        message: 'terminal scope slice lost; later terminals stay in the daemon scope'
      })
      return { file, args, env }
    }
    targetSlice = scopes.slice
  }
  scopeCounter += 1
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
      `--slice=${targetSlice}`,
      `--unit=orca_pty_${scopes.launchId}_${scopeCounter}.scope`,
      ...scopes.properties.map((property) => `--property=${property}`),
      '--',
      ...(unsets.length + sets.length > 0 ? [scopes.envBinary, ...unsets, ...sets] : []),
      file,
      ...args
    ],
    env: managerEnv
  }
}
