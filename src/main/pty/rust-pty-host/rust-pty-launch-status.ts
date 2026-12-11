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
}

let launchAttemptId = 0
let lastLaunchStatus: RustPtyHostLaunchStatus | null = null
let launchObserver: ((status: RustPtyHostLaunchStatus) => void) | null = null

export function getLastRustPtyHostLaunchStatus(): RustPtyHostLaunchStatus | null {
  return lastLaunchStatus
}

export function setRustPtyHostLaunchObserver(
  observer: ((status: RustPtyHostLaunchStatus) => void) | null
): void {
  launchObserver = observer
}

export function recordRustPtyHostLaunchStatus(
  outcome: 'launched' | 'fallback_node',
  reason: RustPtyHostLaunchReason,
  forceNewAttempt = false
): void {
  if (
    !forceNewAttempt &&
    lastLaunchStatus &&
    lastLaunchStatus.outcome === outcome &&
    lastLaunchStatus.reason === reason
  ) {
    return
  }
  launchAttemptId += 1
  lastLaunchStatus = { attemptId: launchAttemptId, outcome, reason }
  try {
    launchObserver?.(lastLaunchStatus)
  } catch {
    // Telemetry observers must never interfere with PTY startup.
  }
}

export function resetRustPtyHostLaunchStatus(): void {
  lastLaunchStatus = null
}

export function isRustPtyHostStartupTimeoutError(error: unknown): boolean {
  return error instanceof Error && /timed out/i.test(error.message)
}
