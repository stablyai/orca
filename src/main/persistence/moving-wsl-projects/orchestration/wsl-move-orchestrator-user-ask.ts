/** The user's Retry, kept on the record while its move is on the way, for its telemetry initiator. */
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
