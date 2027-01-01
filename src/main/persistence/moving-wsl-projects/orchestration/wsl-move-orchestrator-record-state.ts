/**
 * Stamping a record with a new state: a leaf the state machine and its failure, park and notice
 * helpers all build on, so none of them imports another's module for it.
 */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { withUserAskSettled } from './wsl-move-orchestrator-record-compare'

/** The record in a new state, stamped now; shared with the user- and host-event transitions. */
export function withWslMoveOrchestratorState(
  record: WslMoveOrchestratorRecord,
  state: WslMoveOrchestratorState,
  now: number,
  changes: Partial<
    Pick<
      WslMoveOrchestratorRecord,
      | 'attempts'
      | 'oneMoreTryUsed'
      | 'lostMove'
      | 'appVersion'
      | 'answer'
      | 'userAsked'
      | 'userAskedAt'
      | 'notice'
    >
  > = {}
): WslMoveOrchestratorRecord {
  return withUserAskSettled({ ...record, ...changes, state, updatedAt: now })
}
