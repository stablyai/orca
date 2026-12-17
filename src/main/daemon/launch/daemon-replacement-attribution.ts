import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'

// Carry the adapter's cause into launch reporting even if the outgoing daemon self-retires first.
let attributedReplaceReason: DaemonReplaceReason | null = null

export function attributeNextDaemonReplacement(reason: DaemonReplaceReason): void {
  attributedReplaceReason = reason
}

export function takeAttributedDaemonReplacement(): DaemonReplaceReason | null {
  const reason = attributedReplaceReason
  attributedReplaceReason = null
  return reason
}

export function clearAttributedDaemonReplacement(reason?: DaemonReplaceReason): void {
  if (reason === undefined || attributedReplaceReason === reason) {
    attributedReplaceReason = null
  }
}
