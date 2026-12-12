// Telemetry must never fail a terminal spawn, so every error stops here.

import {
  RUST_NATIVE_DAEMON_LAUNCH_DETAILS,
  type RustNativeDaemonLaunchDetail
} from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import type { RustPtyHostLaunchStatus } from '../../pty/rust-pty-host/pty-backend'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

const VALID_REASONS = new Set([
  'ok',
  'disabled_env',
  'binary_missing',
  'spawn_error',
  'startup_timeout',
  'disabled_after_failure'
])

const MAX_TRACKED_INCARNATIONS = 64

// Keyed by launch nonce so each daemon incarnation reports each host launch attempt once.
const observedAttemptByNonce = new Map<string, number>()

function parseDetail(raw: unknown): RustNativeDaemonLaunchDetail | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  for (const allowed of RUST_NATIVE_DAEMON_LAUNCH_DETAILS) {
    if (allowed === raw) {
      return allowed
    }
  }
  // Forward-compatible: future daemon detail enum members degrade to 'other' rather than dropping the event.
  return 'other'
}

function isValidStatus(raw: unknown): raw is Omit<RustPtyHostLaunchStatus, 'detail'> & {
  detail?: unknown
} {
  if (!raw || typeof raw !== 'object') {
    return false
  }
  return (
    'attemptId' in raw &&
    typeof raw.attemptId === 'number' &&
    Number.isInteger(raw.attemptId) &&
    raw.attemptId > 0 &&
    'outcome' in raw &&
    (raw.outcome === 'launched' || raw.outcome === 'fallback_node') &&
    'reason' in raw &&
    typeof raw.reason === 'string' &&
    VALID_REASONS.has(raw.reason)
  )
}

export function observeDaemonRustPtyHostLaunch(
  identity: DaemonEndpointIdentity | null,
  status: unknown
): void {
  try {
    if (!identity?.launchNonce || !isValidStatus(status)) {
      return
    }
    const previousAttemptId = observedAttemptByNonce.get(identity.launchNonce) ?? 0
    if (status.attemptId <= previousAttemptId) {
      return
    }
    const detail = parseDetail(status.detail)
    // Record only a delivered event so a pre-init spawn can still report on a later attach/spawn.
    if (
      trackRustNativeDaemonLaunch({
        daemon: 'terminal_host',
        outcome: status.outcome,
        reason: status.reason,
        ...(detail ? { detail } : {})
      })
    ) {
      observedAttemptByNonce.set(identity.launchNonce, status.attemptId)
      if (observedAttemptByNonce.size > MAX_TRACKED_INCARNATIONS) {
        const oldest = observedAttemptByNonce.keys().next().value
        if (oldest !== undefined) {
          observedAttemptByNonce.delete(oldest)
        }
      }
    }
  } catch {
    // Telemetry is best-effort; a dropped event must not fail a terminal spawn.
  }
}

export function resetObservedDaemonRustPtyHostLaunchesForTest(): void {
  observedAttemptByNonce.clear()
}
