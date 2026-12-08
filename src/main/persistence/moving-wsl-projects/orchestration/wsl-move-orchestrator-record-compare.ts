/**
 * Record comparison, and the user's Retry kept on the record while its move is on the way (for its
 * telemetry initiator), which the comparison has to see.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

const IN_FLIGHT = new Set<WslMoveOrchestratorState['kind']>([
  'pending',
  'deferred',
  'moving',
  'waiting-for-host',
  'backoff'
])

/** Any end or choice settles the ask; a later move is the orchestrator's own. */
export function withUserAskSettled(record: WslMoveOrchestratorRecord): WslMoveOrchestratorRecord {
  if (!record.userAsked || IN_FLIGHT.has(record.state.kind)) {
    return record
  }
  const { userAsked: _settled, ...settled } = record
  return settled
}

/** Records that differ only in when they were written are the same decision. */
export function sameWslMoveOrchestratorRecord(
  a: WslMoveOrchestratorRecord | undefined,
  b: WslMoveOrchestratorRecord
): boolean {
  return (
    a !== undefined &&
    a.attempts === b.attempts &&
    a.appVersion === b.appVersion &&
    a.userAsked === b.userAsked &&
    JSON.stringify(a.acceptedDistro) === JSON.stringify(b.acceptedDistro) &&
    JSON.stringify(a.newDistroProjects) === JSON.stringify(b.newDistroProjects) &&
    JSON.stringify(a.retakeAutomations) === JSON.stringify(b.retakeAutomations) &&
    // A Retry that only clears the answer is a change: the answer gates automatic moves.
    JSON.stringify(a.answer) === JSON.stringify(b.answer) &&
    JSON.stringify(a.state) === JSON.stringify(b.state)
  )
}
