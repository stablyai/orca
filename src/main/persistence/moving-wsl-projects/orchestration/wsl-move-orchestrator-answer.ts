/**
 * The user's answer to a distro's move prompt (Not now, Don't ask again). Stage 2 moves only
 * distros that never answered, so the answer outlives every state the record passes through.
 */
import type {
  WslMoveOrchestratorAnswer,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

/** The stored answer, or the one a record from before the field shows in its parked state. */
export function wslMoveOrchestratorAnswerOf(
  record: WslMoveOrchestratorRecord
): WslMoveOrchestratorAnswer | undefined {
  if (record.answer) {
    return record.answer
  }
  const { state } = record
  if (state.kind !== 'parked') {
    return undefined
  }
  if (state.cause === 'not-asked') {
    return { choice: 'not-asked' }
  }
  return state.reason === 'not-now' && state.until !== undefined
    ? { choice: 'not-now', until: state.until }
    : undefined
}

/** The parked state an answer stands for, where an event would otherwise free the distro. */
export function wslMoveOrchestratorAnsweredState(
  answer: WslMoveOrchestratorAnswer | undefined
): WslMoveOrchestratorState | null {
  if (!answer) {
    return null
  }
  return answer.choice === 'not-asked'
    ? { kind: 'parked', reason: 'declined', cause: 'not-asked' }
    : { kind: 'parked', reason: 'not-now', until: answer.until }
}
