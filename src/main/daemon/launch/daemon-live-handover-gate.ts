import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import { relative } from 'node:path'
import { RUST_PTY_HANDOVER_PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { readFile } from 'node:fs/promises'
import type { RustNativeDaemonLaunchDetail } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { errorMessage } from '../../../shared/errors/error-message'
import { orcadCandidateUncommitted } from '../../orcad/host-lifecycle/orcad-supervisor-channel'
import { resolveDetachedRustPtyHostEndpoint } from '../../pty/rust-pty-host/rust-pty-host-endpoint'
import { DaemonConnectionLostError, DaemonRequestTimeoutError } from '../protocol/daemon-errors'
import { cgroupPathFromProc, scopeUnitFromCgroupPath } from '../process-scopes/daemon-cgroup-scope'
import {
  isDaemonScopeUnit,
  isTerminalHostScopeUnit,
  readProcessCgroup
} from '../process-scopes/terminal-host-scope'
import type { DaemonProcessHandle } from './daemon-spawner'

export {
  confirmHandoverIncumbentExited,
  isDaemonProcessConfirmedExited,
  waitForDaemonEndpointAndProcessDead
} from './daemon-endpoint-exit-wait'

export type LiveHandoverAttemptResult =
  | { status: 'handed-over'; handle: DaemonProcessHandle }
  | { status: 'incumbent-exited' }
  | { status: 'declined' }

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
  _kind: 'same-protocol' | 'cross-protocol',
  options?: {
    platform?: NodeJS.Platform
    runtimeDir?: string
    daemonPidPath?: string
    procRoot?: string
  }
): Promise<string | null> {
  if (orcadCandidateUncommitted()) {
    return 'update candidate is not committed yet; keeping the running daemon so rollback preserves open terminals'
  }
  const platform = options?.platform ?? process.platform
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
  if (reason === 'private_host_active') {
    return 'updated daemon already owns active terminals on a private host'
  }
  if (reason === 'windows_host_job_unreleasable') {
    return 'running Windows daemon cannot release its host job; keeping it so open terminals stay alive'
  }
  if (reason === 'handover_export_in_progress') {
    return 'target daemon is already exporting or retiring'
  }
  if (reason === 'handover_import_in_progress') {
    return 'target daemon already has a handover import in progress'
  }
  if (reason === 'spawns_in_flight') {
    return 'target daemon has terminal spawns in flight'
  }
  if (reason === 'other_clients_connected') {
    return 'another client is still connected to the running daemon'
  }
  return reason || 'incumbent declined handover'
}

function safeLowerErrorMessage(error: unknown): string {
  try {
    return errorMessage(error).toLowerCase()
  } catch {
    return ''
  }
}

export function classifyHandoverFailureDetail(
  error: unknown,
  stage: 'connect' | 'staged_launch' | 'export' | 'import' | 'rebind'
): RustNativeDaemonLaunchDetail {
  const msg = safeLowerErrorMessage(error)
  if (msg.includes('private host is active')) {
    return 'private_host_active'
  }
  if (stage === 'staged_launch') {
    // Classify only the primary error line so child stderr tails cannot hijack early-exit classification.
    const primaryLine = msg.split('\n', 1)[0] ?? msg
    if (/exited-before-ready|exited during startup/.test(primaryLine)) {
      return 'staged_launch_exited_early'
    }
    if (/deadline|timed out|timeout/.test(primaryLine)) {
      return 'staged_launch_timeout'
    }
    if (/bootstrap-refused|launchd refused/.test(primaryLine)) {
      return 'staged_launch_bootstrap_refused'
    }
    if (
      /prepare-failed|preparation failed|could not write the macos terminal service job/.test(
        primaryLine
      )
    ) {
      return 'staged_launch_prepare_failed'
    }
    return 'staged_launch_failed'
  }
  if (msg.includes('timed out connecting') || msg.includes('timed out waiting')) {
    return 'connect_timeout'
  }
  if (stage === 'connect') {
    return msg.includes('timed out') || msg.includes('timeout')
      ? 'connect_timeout'
      : 'connect_failed'
  }
  if (stage === 'rebind') {
    return 'rebind_failed'
  }
  if (
    error instanceof DaemonRequestTimeoutError ||
    msg.includes('timed out') ||
    msg.includes('timeout')
  ) {
    return 'rpc_timeout'
  }
  if (error instanceof DaemonConnectionLostError) {
    return 'connect_failed'
  }
  if (stage === 'import') {
    return 'adopt_failed'
  }
  return 'other'
}

export function logKeepingRunningDaemon(reason: string): void {
  console.warn(
    `[daemon] Keeping the running terminal daemon: cannot take over in place (${reason})`
  )
}

export type CrossProtocolHandoverOptions = {
  onImported?: (launchNonce: string) => void
  legacy: { protocolVersion: number; socketPath: string; tokenPath: string; pidPath: string }
  current: {
    protocolVersion: number
    socketPath: string
    tokenPath: string
    onInheritedSessions?: () => void
  }
}

export function canTransferBetweenProtocols(
  legacy: CrossProtocolHandoverOptions['legacy'],
  current: CrossProtocolHandoverOptions['current']
): boolean {
  return (
    Number.isSafeInteger(current.protocolVersion) &&
    current.protocolVersion > legacy.protocolVersion &&
    !!relative(current.socketPath, legacy.socketPath) &&
    !!relative(current.tokenPath, legacy.tokenPath) &&
    legacy.protocolVersion >= RUST_PTY_HANDOVER_PROTOCOL_VERSION
  )
}

export function canHandOverWindowsSource(
  client: Pick<DaemonClient, 'getDaemonIdentity'>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform !== 'win32' || client.getDaemonIdentity()?.windowsReleasableHostJob === true
}

export function sameProtocolIncumbentDeclineReason(
  client: Pick<DaemonClient, 'getDaemonIdentity'>,
  expected?: DaemonEndpointIdentity | number
): string | null {
  const owner = client.getDaemonIdentity()
  if (
    expected &&
    (!owner ||
      (typeof expected === 'number'
        ? owner.pid !== expected
        : !sameEndpointIdentity(expected, owner)))
  ) {
    return 'endpoint is already owned by a replacement daemon'
  }
  return canHandOverWindowsSource(client) ? null : 'windows_host_job_unreleasable'
}
