/**
 * The notice of what Orca's own moves (Stage 2) did while the user was away: what moved, or that
 * it stopped for good and needs them. Kept on the record apart from its state, until dismissed.
 */
import type {
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveVisibleNotice } from '../../../../shared/wsl-move/wsl-move-orchestrator-notice'
import type { WslMoveOutcome } from './wsl-move-orchestrator-outcome'
import type { WslMoveOrchestratorPorts } from './wsl-move-orchestrator-ports'

/** `next` with the notice Orca's own move earned; the user's own move tells them in its dialog. */
export function withWslMoveOwnMoveNotice(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  outcome: WslMoveOutcome,
  context: { trigger: WslMoveOrchestratorTrigger }
): WslMoveOrchestratorRecord {
  if (context.trigger === 'user' || record.userAsked) {
    return next
  }
  const notice = earnedNotice(record, next, outcome)
  return notice ? { ...next, notice } : next
}

function earnedNotice(
  record: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord,
  outcome: WslMoveOutcome
): WslMoveOrchestratorNotice | null {
  if (outcome.next === 'done') {
    return { kind: 'moved', migrationId: outcome.migrationId }
  }
  if (outcome.next === 'waiting') {
    return { kind: 'moved', migrationId: outcome.migrationId, pending: true }
  }
  return wslMoveNeedsAttention(record, next)
}

/** A park no retry or build leaves, reached just now. */
export function wslMoveNeedsAttention(
  before: WslMoveOrchestratorRecord,
  next: WslMoveOrchestratorRecord
): WslMoveOrchestratorNotice | null {
  const { state } = next
  if (state.kind !== 'parked') {
    return null
  }
  if (state.reason !== 'attempts-exhausted' && state.reason !== 'path-conflict') {
    return null
  }
  const already = before.state.kind === 'parked' && before.state.reason === state.reason
  return already ? null : { kind: 'needs-attention', reason: state.reason }
}

/**
 * A committed record's telemetry: a row per new state or attempt (so a backoff series shows each
 * failure), one when a notice becomes visible, and one when the user dismisses it.
 */
export function trackWslMoveCommit(
  ports: Pick<WslMoveOrchestratorPorts, 'track'>,
  trigger: WslMoveOrchestratorTrigger,
  previous: WslMoveOrchestratorRecord | undefined,
  next: WslMoveOrchestratorRecord,
  cause?: Parameters<WslMoveOrchestratorPorts['track']>[2]
): void {
  if (previous?.state.kind !== next.state.kind || previous.attempts !== next.attempts) {
    ports.track(trigger, next, cause)
  }
  const before = wslMoveVisibleNotice(previous)
  const after = wslMoveVisibleNotice(next)
  if (after && JSON.stringify(before) !== JSON.stringify(after)) {
    ports.track(trigger, next, undefined, { kind: 'notice-shown' })
  } else if (before && !next.notice) {
    ports.track(trigger, next, undefined, { kind: 'notice-seen' })
  }
}
