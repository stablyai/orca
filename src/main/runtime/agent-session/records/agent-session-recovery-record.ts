import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  dismissedOffer,
  readAutomaticReservationLedger
} from './agent-session-recovery-automatic-ledger'
import { normalizeState, shouldReplaceMarker } from './agent-session-recovery-capsule-entries'
import {
  readRecoveryCapsuleState,
  serializeRecoveryCapsule,
  writeRecoveryFileDurable
} from './agent-session-recovery-capsule-file'

export async function recordConfirmedInterruptions(
  filePath: string,
  markers: readonly AgentSessionResumeMarker[],
  now: number
): Promise<void> {
  const { records, dismissedAt } = await prepareRecoveryRecord(filePath, markers, now)
  const serialized = serializeRecoveryCapsule(records, now, dismissedAt)
  // Retry the same bytes under the same lock. Replaying after unlock could revive a spent offer.
  const write = () => writeRecoveryFileDurable(filePath, serialized)
  await write().catch(write)
}

export async function prepareRecoveryRecord(
  filePath: string,
  markers: readonly AgentSessionResumeMarker[],
  now: number
) {
  const state = await readRecoveryCapsuleState(filePath)
  const { entries, failed } = normalizeState(state, now)
  const bySession = new Map(entries.map((entry) => [entry.marker.sessionId, entry]))
  const failedBySession = new Map(failed.map((failure) => [failure.marker.sessionId, failure]))
  const dismissedAt = state.dismissedAt
  const ledger = await readAutomaticReservationLedger(filePath)
  for (const marker of markers) {
    if (
      (dismissedAt !== undefined && marker.recordedAt <= dismissedAt) ||
      (ledger !== null && dismissedOffer(ledger, marker))
    ) {
      continue
    }
    const existing = bySession.get(marker.sessionId)
    if (existing?.state === 'in-progress') {
      const current = existing.replacement ?? existing.marker
      if (
        shouldReplaceMarker(current, marker) &&
        (marker.recordedAt > current.recordedAt || marker.teardownId !== current.teardownId)
      ) {
        bySession.set(marker.sessionId, { ...existing, replacement: marker })
      }
      continue
    }
    const failure = failedBySession.get(marker.sessionId)
    if (
      (existing && !shouldReplaceMarker(existing.marker, marker)) ||
      (failure && !shouldReplaceMarker(failure.marker, marker))
    ) {
      continue
    }
    // A newer witness than a recorded failure supersedes it when the records are normalized.
    bySession.set(marker.sessionId, { state: 'pending', marker })
  }
  return { records: { entries: [...bySession.values()], failed }, dismissedAt, ledger }
}
