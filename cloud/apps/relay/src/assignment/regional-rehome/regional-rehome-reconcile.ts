import type { IdleRegionalRehomeRequest } from '@orca-cloud/relay-contract/idle-regional-rehome'
import { assignmentRow } from '../assignment-locks.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'

export async function reconcileIdleRegionalRehome(
  context: AssignmentStoreContext,
  request: IdleRegionalRehomeRequest
): Promise<'committed' | 'not-committed' | 'stale'> {
  return context.database.transaction(async (transaction) => {
    // Absence is definitive only after the same assignment lock as commit/activation.
    const assignment = await assignmentRow(transaction, request)
    const attempt = (
      await transaction.queryLocked(
        `SELECT * FROM relay_region_rehome_attempts WHERE attempt_id = ?`,
        [request.attemptId]
      )
    )[0]
    if (attempt) {
      return attempt.user_id === request.userId &&
        attempt.relay_host_id === request.relayHostId &&
        attempt.source_cell_id === request.sourceCellId &&
        attempt.source_cell_incarnation === request.sourceCellIncarnation &&
        Number(attempt.previous_epoch) === request.sourceAssignmentEpoch &&
        Number(attempt.source_generation) === request.sourceGeneration &&
        attempt.target_cell_id === request.targetCellId &&
        attempt.aborted_at == null
        ? 'committed'
        : 'stale'
    }
    if (
      !assignment ||
      assignment.cell_id !== request.sourceCellId ||
      Number(assignment.assignment_epoch) !== request.sourceAssignmentEpoch
    ) {
      return 'stale'
    }
    const control = (
      await transaction.query(
        `SELECT capability.generation, capability.cell_incarnation
         FROM relay_control_capabilities capability
         JOIN relay_assignment_activity_leases lease
           ON lease.user_id = capability.user_id AND lease.relay_host_id = capability.relay_host_id
          AND lease.activity_id = capability.activity_id
         WHERE capability.user_id = ? AND capability.relay_host_id = ?
           AND capability.cell_id = ? AND capability.assignment_epoch = ?
           AND lease.activity_kind = 'control' AND lease.expires_at > ?
         ORDER BY capability.generation DESC LIMIT 1`,
        [
          request.userId,
          request.relayHostId,
          request.sourceCellId,
          request.sourceAssignmentEpoch,
          context.now()
        ]
      )
    )[0]
    return control &&
      Number(control.generation) === request.sourceGeneration &&
      control.cell_incarnation === request.sourceCellIncarnation
      ? 'not-committed'
      : 'stale'
  })
}
