// The one place a paired server's Dispatch is recorded here, with who started it.
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import type { OrchestrationDb } from '../orchestration-db'
import type { RemoteRunLinkRow } from './remote-run-links'
import { getRemoteDispatch, type RemoteDispatchRow } from './remote-dispatch-records'
import { OrchestrationError } from '../../orchestration-error'
import { writtenRow } from './written-row'

// The asker's terminal and turn come only from the placement, and never change once proven.
const NO_ASKER = `remote_dispatches.creator_handle IS NULL
  AND remote_dispatches.creator_turn_source IS NULL AND remote_dispatches.asker_proven = 0`

export type RemoteDispatchIdentity = {
  dispatchId: string
  taskId: string
  agent?: string | null
  taskTitle?: string | null
  worktreeId?: string | null
  /** The server's Dispatch this one continues (a follow-up): inherits creator and fallback agent. */
  followUpOf?: string | null
  /** The server's Dispatch that started it (a helper) or preceded it: inherits creator only. */
  earlierDispatchId?: string | null
}

/** Identity only: which server runs the Dispatch, for which Task, in which workspace, and who started
 *  it. State comes from the server's queue. Every path that learns of a server's Dispatch records it
 *  here, so its creator is stamped in this one place: its placement's (whoever started the Task
 *  there), else the earlier Dispatch's it continues or was started by. The first creator stands; a
 *  later answer only fills what is missing, so the queue and a start's answer agree in any order.
 *  `known`: the Dispatch's record, when the caller already read it. */
export function ensureRemoteDispatchRecord(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  identity: RemoteDispatchIdentity,
  known = getRemoteDispatch(db, identity.dispatchId)
): RemoteDispatchRow {
  // Dispatch IDs are global: one recorded for another server, Run or Task is not this link's to
  // change, so a paired server naming it is refused before anything is written.
  if (
    known &&
    (known.conversation_id !== link.conversation_id ||
      known.environment_id !== link.environment_id ||
      known.run_id !== link.run_id ||
      known.task_id !== identity.taskId)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${identity.dispatchId} is recorded here for another server, Run or Task, so a paired server cannot change it.`
    )
  }
  const agent = identity.agent?.trim() || null
  const taskTitle = identity.taskTitle?.trim()
    ? buildOrchestrationTaskDisplayMetadata({ spec: '', taskTitle: identity.taskTitle })
        .taskTitle || null
    : null
  db.db
    .prepare(
      `WITH creator AS (
         SELECT creator_orca_session_id AS session, creator_pane_key AS pane, 1 AS rank
         FROM remote_placements WHERE task_id = ?5 AND conversation_id = ?2
         UNION ALL
         SELECT creator_orca_session_id, creator_pane_key, 2
         FROM remote_dispatches WHERE dispatch_id = ?8 AND conversation_id = ?2
       ),
       chosen AS (
         SELECT session, pane FROM creator WHERE session IS NOT NULL OR pane IS NOT NULL
         ORDER BY rank LIMIT 1
       ),
       prior_agent AS (
         SELECT NULLIF(trim(agent), '') AS agent FROM remote_dispatches
         WHERE dispatch_id = ?9 AND conversation_id = ?2
       ),
       asker AS (
         SELECT creator_handle AS handle, creator_turn_source AS turn
         FROM remote_placements WHERE task_id = ?5 AND conversation_id = ?2
       )
       INSERT INTO remote_dispatches (
         dispatch_id, conversation_id, run_id, environment_id, task_id, agent, task_title,
         creator_orca_session_id, creator_pane_key, creator_handle, creator_turn_source, worktree_id
       )
       SELECT ?1, ?2, ?3, ?4, ?5, COALESCE(?6, (SELECT agent FROM prior_agent)), ?10,
         (SELECT session FROM chosen), (SELECT pane FROM chosen),
         (SELECT handle FROM asker), (SELECT turn FROM asker), ?7
       WHERE true
       ON CONFLICT(dispatch_id) DO UPDATE SET
         agent = COALESCE(NULLIF(trim(remote_dispatches.agent), ''), excluded.agent),
         task_title = COALESCE(NULLIF(trim(remote_dispatches.task_title), ''), excluded.task_title),
         worktree_id = COALESCE(remote_dispatches.worktree_id, excluded.worktree_id),
         creator_orca_session_id = CASE
           WHEN remote_dispatches.creator_orca_session_id IS NULL
             AND remote_dispatches.creator_pane_key IS NULL
           THEN excluded.creator_orca_session_id ELSE remote_dispatches.creator_orca_session_id END,
         creator_pane_key = CASE
           WHEN remote_dispatches.creator_orca_session_id IS NULL
             AND remote_dispatches.creator_pane_key IS NULL
           THEN excluded.creator_pane_key ELSE remote_dispatches.creator_pane_key END,
         creator_handle = CASE WHEN ${NO_ASKER}
           THEN excluded.creator_handle ELSE remote_dispatches.creator_handle END,
         creator_turn_source = CASE WHEN ${NO_ASKER}
           THEN excluded.creator_turn_source ELSE remote_dispatches.creator_turn_source END`
    )
    .run(
      identity.dispatchId,
      link.conversation_id,
      link.run_id,
      link.environment_id,
      identity.taskId,
      agent,
      identity.worktreeId ?? null,
      identity.followUpOf ?? identity.earlierDispatchId ?? null,
      identity.followUpOf ?? null,
      taskTitle
    )
  return writtenRow(getRemoteDispatch(db, identity.dispatchId), `Dispatch ${identity.dispatchId}`)
}
