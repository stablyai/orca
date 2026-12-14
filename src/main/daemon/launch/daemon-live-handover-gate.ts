import { readFile } from 'node:fs/promises'
import { resolveDetachedRustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { cgroupPathFromProc, scopeUnitFromCgroupPath } from '../process-scopes/daemon-cgroup-scope'
import {
  isDaemonScopeUnit,
  isTerminalHostScopeUnit,
  readProcessCgroup
} from '../process-scopes/terminal-host-scope'

async function readPidFromRecord(pidPath: string): Promise<number | null> {
  try {
    const raw = await readFile(pidPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'pid' in parsed &&
      typeof parsed.pid === 'number' &&
      Number.isSafeInteger(parsed.pid) &&
      parsed.pid > 0
    ) {
      return parsed.pid
    }
    return null
  } catch {
    return null
  }
}

export async function liveHandoverDeclineReason(
  kind: 'same-protocol' | 'cross-protocol',
  options?: {
    platform?: NodeJS.Platform
    runtimeDir?: string
    daemonPidPath?: string
    procRoot?: string
  }
): Promise<string | null> {
  const platform = options?.platform ?? process.platform
  if (platform === 'win32') {
    return 'Windows terminal jobs are still bound to the running daemon; keeping it so open terminals stay alive'
  }
  if (kind === 'same-protocol') {
    return 'same-protocol live handover is temporarily disabled while per-platform takeover is rolled out'
  }
  if (platform === 'linux') {
    if (!options?.runtimeDir) {
      return 'could not locate the running terminal host; keeping the running daemon so open terminals stay alive'
    }
    const hostPid = await readPidFromRecord(
      resolveDetachedRustPtyHostEndpoint(options.runtimeDir).pidPath
    )
    if (hostPid === null) {
      return 'could not read the running terminal host process record; keeping the running daemon so open terminals stay alive'
    }
    const cgroup = await readProcessCgroup(hostPid, options.procRoot)
    if (cgroup === null) {
      return 'could not verify the running terminal host scope; keeping the running daemon so open terminals stay alive'
    }
    const path = cgroupPathFromProc(cgroup)
    const unit = path ? scopeUnitFromCgroupPath(path) : null
    if (isDaemonScopeUnit(unit)) {
      return 'running terminal host shares the daemon scope; keeping it so open terminals stay alive'
    }
    if (!isTerminalHostScopeUnit(unit)) {
      const daemonPid = options.daemonPidPath
        ? await readPidFromRecord(options.daemonPidPath)
        : null
      const daemonCgroup =
        daemonPid === null ? null : await readProcessCgroup(daemonPid, options.procRoot)
      if (daemonCgroup === null) {
        return 'could not verify the running terminal daemon scope; keeping it so open terminals stay alive'
      }
      const daemonPath = cgroupPathFromProc(daemonCgroup)
      const daemonUnit = daemonPath ? scopeUnitFromCgroupPath(daemonPath) : null
      if (isDaemonScopeUnit(daemonUnit)) {
        return 'running terminal daemon owns a daemon-bound terminal slice; keeping it so open terminals stay alive'
      }
    }
    return null
  }
  return null
}

export function describeHandoverDeclineReason(reason: string | undefined): string {
  if (reason === 'detached_rust_host_inactive' || reason === 'non_rust_sessions_present') {
    return 'this install has no terminal host that can move running sessions'
  }
  return reason || 'incumbent declined handover'
}

export function logKeepingRunningDaemon(reason: string): void {
  console.warn(
    `[daemon] Keeping the running terminal daemon: cannot take over in place (${reason})`
  )
}
