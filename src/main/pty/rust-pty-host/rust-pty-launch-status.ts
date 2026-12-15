import type { RustNativeDaemonLaunchDetail } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

export type RustPtyHostLaunchReason =
  | 'ok'
  | 'disabled_env'
  | 'binary_missing'
  | 'spawn_error'
  | 'startup_timeout'
  | 'disabled_after_failure'

export type RustPtyHostLaunchStatus = {
  attemptId: number
  outcome: 'launched' | 'fallback_node'
  reason: RustPtyHostLaunchReason
  detail?: RustNativeDaemonLaunchDetail
}

let launchAttemptId = 0
let lastLaunchStatus: RustPtyHostLaunchStatus | null = null
let launchObserver: ((status: RustPtyHostLaunchStatus) => void) | null = null

export function getLastRustPtyHostLaunchStatus(): RustPtyHostLaunchStatus | null {
  return lastLaunchStatus
}

export function describeBunStandaloneLaunchFailure(candidates: string[]): string {
  const status = lastLaunchStatus
  const detail = status
    ? `reason=${status.reason}${status.detail ? `, detail=${status.detail}` : ''}`
    : 'reason=unknown'
  return `orca-terminal-host binary is missing or failed to start under standalone Bun (${detail}; candidates=[${candidates.slice(0, 6).join(', ')}])`
}

export function setRustPtyHostLaunchObserver(
  observer: ((status: RustPtyHostLaunchStatus) => void) | null
): void {
  launchObserver = observer
}

export function recordRustPtyHostLaunchStatus(
  outcome: 'launched' | 'fallback_node',
  reason: RustPtyHostLaunchReason,
  forceNewAttempt = false,
  detail?: RustNativeDaemonLaunchDetail
): void {
  if (
    !forceNewAttempt &&
    lastLaunchStatus &&
    lastLaunchStatus.outcome === outcome &&
    lastLaunchStatus.reason === reason &&
    lastLaunchStatus.detail === detail
  ) {
    return
  }
  launchAttemptId += 1
  lastLaunchStatus = {
    attemptId: launchAttemptId,
    outcome,
    reason,
    ...(detail ? { detail } : {})
  }
  try {
    launchObserver?.(lastLaunchStatus)
  } catch {
    // Telemetry observers must never interfere with PTY startup.
  }
}

export function resetRustPtyHostLaunchStatus(): void {
  lastLaunchStatus = null
}

function safeErrorMessage(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return ''
  }
}

function readErrnoField(error: unknown, field: 'code' | 'syscall'): string {
  if (!error || typeof error !== 'object') {
    return ''
  }
  if (field === 'code' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  if (field === 'syscall' && 'syscall' in error && typeof error.syscall === 'string') {
    return error.syscall
  }
  return ''
}

export function isRustPtyHostStartupTimeoutError(error: unknown): boolean {
  return error instanceof Error && /timed out|timeout/i.test(error.message)
}

export function classifyRustPtyHostLaunchError(error: unknown): RustNativeDaemonLaunchDetail {
  const message = safeErrorMessage(error)
  const syscall = readErrnoField(error, 'syscall')
  const code = readErrnoField(error, 'code')
  if (/exited early|exited \(code=/i.test(message)) {
    return 'exited_early'
  }
  if (/timed out waiting|timed out connecting/i.test(message)) {
    return 'connect_timeout'
  }
  if (/request .* timed out|timed out|timeout/i.test(message)) {
    return 'rpc_timeout'
  }
  if (
    syscall === 'spawn' ||
    /^spawn\b/i.test(message) ||
    /^(EACCES|EPERM|ENOEXEC|EBADARCH|EAGAIN|EMFILE|ENOMEM)$/.test(code) ||
    /\b(EACCES|EPERM|ENOEXEC|EBADARCH)\b/.test(message)
  ) {
    return 'spawn_failed'
  }
  if (
    /ECONNREFUSED|ENOENT|EBUSY|EPIPE|ECONNRESET|transport closed|bridge is closed/i.test(message)
  ) {
    return 'connect_failed'
  }
  return 'other'
}
