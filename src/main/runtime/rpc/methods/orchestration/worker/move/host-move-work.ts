import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { ARCHIVE_HERE, relayLatestTurn } from './session-archive-relay'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'

/** A Task a move or resume is restoring onto a host now, and the host its work came from. */
export type RestoringTaskWork = { taskId: string; sourceDispatchId: string }

/**
 * The work being restored onto `environmentId` right now: moves and resumes past their seal whose
 * target is that host. The restore fetches the Task's repo there before any launch token exists.
 */
export function restoringTasksOnHost(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  environmentId: string
): RestoringTaskWork[] {
  const rows = runtime.parts.orchestration
    .getOrchestrationDb()
    .db.prepare(
      `SELECT task_id, current_dispatch_id FROM task_move_generations
        WHERE target = ? AND state IN ('moving', 'resuming') AND phase IN ('sealed', 'starting')`
    )
    .all(environmentId)
  return rows.flatMap((row) =>
    typeof row.task_id === 'string' && typeof row.current_dispatch_id === 'string'
      ? [{ taskId: row.task_id, sourceDispatchId: row.current_dispatch_id }]
      : []
  )
}

/**
 * Before a pool member is destroyed: copy the newest archived turn of every live attempt there (the
 * Task's current one, not settled or superseded) to this Orca. Null when all are saved (or there is nothing to save), else why not.
 */
export async function memberWorkArchived(
  runtime: OrcaRuntimeService,
  environmentId: string
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const rows = db.db
    .prepare(
      `SELECT d.dispatch_id, d.task_id, d.conversation_id FROM remote_dispatches d
         JOIN remote_placements p ON p.task_id = d.task_id AND p.dispatch_id = d.dispatch_id
        WHERE d.environment_id = ? AND d.task_settled_here = 0
          AND d.status IN ('pending', 'dispatched')`
    )
    .all(environmentId)
  const unsaved: string[] = []
  for (const row of rows) {
    const { dispatch_id: dispatchId, task_id: taskId, conversation_id: conversationId } = row
    if (
      typeof dispatchId !== 'string' ||
      typeof taskId !== 'string' ||
      typeof conversationId !== 'string'
    ) {
      continue
    }
    const link = getRemoteRunLink(db, conversationId)
    const saved = link
      ? await relayLatestTurn(
          runtime,
          { taskId, dispatchId },
          { kind: 'server', link },
          ARCHIVE_HERE
        )
          .then(() => true)
          // A worker that never ended a turn has nothing archived, and nothing to save.
          .catch(
            (error: unknown) =>
              error instanceof OrchestrationError && error.code === 'session_archive_missing'
          )
      : false
    if (!saved) {
      unsaved.push(dispatchId)
    }
  }
  return unsaved.length === 0
    ? null
    : `The newest turn of ${unsaved.join(', ')} is not saved on the coordinator yet; move or stop those workers first.`
}
