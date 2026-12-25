import { BotFailureError } from '../../../../../shared/bots/bot-failure-copy'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { WorkspaceExecution } from './bot-group-workspace-authority'

export type PersistedExitProofInput = {
  sessionId: string
  fence: number
  generation: string
  rootExited: boolean
  workloadExited: boolean
  deathEvidenceKind?: string | null
  outcomeLost?: boolean
  recordedAt?: number
}

/** Persist verified or observed exit proof in SQLite so cold-restart recheck never relies on in-memory state. */
export function recordWorkspaceExitProof(
  { db }: OrchestrationDbConnection,
  proof: PersistedExitProofInput
): void {
  if (!proof.sessionId || !proof.generation || !Number.isSafeInteger(proof.fence)) {
    return
  }
  db.prepare(
    `INSERT INTO bot_workspace_exit_proofs(session_id,fence,generation,root_exited,workload_exited,death_evidence_kind,outcome_lost,recorded_at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(session_id,fence,generation) DO UPDATE SET
       root_exited=CASE WHEN excluded.root_exited=1 THEN 1 ELSE bot_workspace_exit_proofs.root_exited END,
       workload_exited=CASE WHEN excluded.workload_exited=1 THEN 1 ELSE bot_workspace_exit_proofs.workload_exited END,
       death_evidence_kind=COALESCE(excluded.death_evidence_kind,bot_workspace_exit_proofs.death_evidence_kind),
       outcome_lost=CASE WHEN excluded.outcome_lost=1 THEN 1 ELSE bot_workspace_exit_proofs.outcome_lost END,
       recorded_at=excluded.recorded_at`
  ).run(
    proof.sessionId,
    proof.fence,
    proof.generation,
    proof.rootExited ? 1 : 0,
    proof.workloadExited ? 1 : 0,
    proof.deathEvidenceKind ?? null,
    proof.outcomeLost ? 1 : 0,
    proof.recordedAt ?? Date.now()
  )
}

export function readVerifiedExitProof(
  { db }: OrchestrationDbConnection,
  sessionId: string,
  expectedFence?: number,
  expectedGeneration?: string | null
): { fence: number; generation: string } | null {
  const row =
    expectedFence !== undefined && expectedGeneration
      ? db
          .prepare(
            `SELECT fence, generation FROM bot_workspace_exit_proofs
             WHERE session_id=? AND fence=? AND generation=?
               AND root_exited=1 AND workload_exited=1 AND death_evidence_kind IS NULL AND outcome_lost=0`
          )
          .get(sessionId, expectedFence, expectedGeneration)
      : expectedFence !== undefined
        ? db
            .prepare(
              `SELECT fence, generation FROM bot_workspace_exit_proofs
               WHERE session_id=? AND fence=?
                 AND root_exited=1 AND workload_exited=1 AND death_evidence_kind IS NULL AND outcome_lost=0
               ORDER BY recorded_at DESC LIMIT 1`
            )
            .get(sessionId, expectedFence)
        : db
            .prepare(
              `SELECT fence, generation FROM bot_workspace_exit_proofs
               WHERE session_id=?
                 AND root_exited=1 AND workload_exited=1 AND death_evidence_kind IS NULL AND outcome_lost=0
               ORDER BY recorded_at DESC LIMIT 1`
            )
            .get(sessionId)
  return row ? { fence: Number(row.fence), generation: String(row.generation) } : null
}

export type PersistedProcessHandle = {
  sessionId: string
  fence: number
  generation: string
  pid: number
  pgid: number
  startedAt: string
  command: string
  recordedAt?: number
}

export function recordWorkspaceProcessHandle(
  { db }: OrchestrationDbConnection,
  handle: PersistedProcessHandle
): void {
  if (
    !handle.sessionId ||
    !handle.generation ||
    !Number.isSafeInteger(handle.fence) ||
    !Number.isSafeInteger(handle.pid) ||
    handle.pid <= 0 ||
    !Number.isSafeInteger(handle.pgid) ||
    handle.pgid <= 0
  ) {
    return
  }
  db.prepare(
    `INSERT OR REPLACE INTO bot_workspace_process_handles(session_id,fence,generation,pid,pgid,started_at,command,recorded_at)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run(
    handle.sessionId,
    handle.fence,
    handle.generation,
    handle.pid,
    handle.pgid,
    handle.startedAt,
    handle.command,
    handle.recordedAt ?? Date.now()
  )
}

export function readWorkspaceProcessHandle(
  { db }: OrchestrationDbConnection,
  sessionId: string,
  expectedFence?: number,
  expectedGeneration?: string | null
): PersistedProcessHandle | null {
  const row =
    expectedFence !== undefined && expectedGeneration
      ? db
          .prepare(
            `SELECT session_id,fence,generation,pid,pgid,started_at,command,recorded_at
             FROM bot_workspace_process_handles
             WHERE session_id=? AND fence=? AND generation=?`
          )
          .get(sessionId, expectedFence, expectedGeneration)
      : expectedFence !== undefined
        ? db
            .prepare(
              `SELECT session_id,fence,generation,pid,pgid,started_at,command,recorded_at
               FROM bot_workspace_process_handles
               WHERE session_id=? AND fence=?
               ORDER BY recorded_at DESC LIMIT 1`
            )
            .get(sessionId, expectedFence)
        : db
            .prepare(
              `SELECT session_id,fence,generation,pid,pgid,started_at,command,recorded_at
               FROM bot_workspace_process_handles
               WHERE session_id=?
               ORDER BY recorded_at DESC LIMIT 1`
            )
            .get(sessionId)
  return row
    ? {
        sessionId: String(row.session_id),
        fence: Number(row.fence),
        generation: String(row.generation),
        pid: Number(row.pid),
        pgid: Number(row.pgid),
        startedAt: String(row.started_at),
        command: String(row.command),
        recordedAt: Number(row.recorded_at)
      }
    : null
}

export function isWorkspaceSessionRevoked(
  conn: OrchestrationDbConnection | undefined,
  sessionId: string
): boolean {
  const db = conn?.db
  if (!db) {
    return false
  }
  try {
    return Boolean(
      db
        .prepare(
          'SELECT 1 FROM bot_workspace_revocations WHERE session_id=? UNION ALL SELECT 1 FROM bot_group_workspace_stops WHERE session_id=? LIMIT 1'
        )
        .get(sessionId, sessionId)
    )
  } catch {
    return false
  }
}

export function verifiedSource(
  { db }: OrchestrationDbConnection,
  route: WorkspaceExecution,
  rootId?: string
) {
  if (route.revision >= 0) {
    return route
  }
  const source = db
    .prepare(`SELECT s.session_id,s.revision,r.root FROM bot_workspace_resume r
 JOIN bot_group_workspace_sessions s ON r.source=s.session_id
 JOIN bot_group_operations o ON o.operation_id=r.op AND o.message_id=r.root
 WHERE r.fresh=? AND s.service_id=? AND s.group_id=? AND s.room_id=? AND s.bot_id=? AND s.member=? AND s.target=? AND -r.rowid=?
 AND (
   (EXISTS(SELECT 1 FROM bot_group_workspace_stops h WHERE h.session_id=r.source AND h.ticket=r.ticket AND h.pending=0)
    AND NOT EXISTS(SELECT 1 FROM bot_workspace_revocations WHERE session_id=r.source))
   OR
   (EXISTS(SELECT 1 FROM bot_workspace_revocations rv
      JOIN bot_workspace_restriction_tickets rs ON rs.ticket=rv.ticket AND rs.group_id=s.group_id AND rs.bot_id=s.bot_id
      WHERE rv.session_id=r.source AND rv.ticket=r.ticket AND rs.pending=0)
    AND NOT EXISTS(SELECT 1 FROM bot_workspace_stop_instances x WHERE x.ticket=r.ticket AND x.confirmed=0))
 )`)
    .get(
      route.sessionId,
      route.serviceId,
      route.groupId,
      route.roomId,
      route.botId,
      route.member,
      JSON.stringify(route.target),
      route.revision
    )
  if (!source || (rootId && source.root !== rootId)) {
    throw new BotFailureError('groupRequestUnverifiable')
  }
  return { ...route, sessionId: String(source.session_id), revision: Number(source.revision) }
}

export function resumeTicket({ db }: OrchestrationDbConnection, source: string, operation: string) {
  const stopRow = db
    .prepare(`SELECT h.ticket FROM bot_group_workspace_stops h
 JOIN bot_workspace_stop_instances i ON i.ticket=h.ticket AND i.session=h.session_id
 JOIN bot_group_workspace_sessions seat ON seat.session_id=h.session_id
 JOIN bot_groups g ON g.id=seat.group_id
 JOIN bot_group_operations operation ON operation.operation_id=?
 JOIN bot_group_messages post ON post.id=operation.message_id AND post.group_id=seat.group_id
 WHERE h.session_id=? AND h.pending=0 AND i.confirmed=1
 AND EXISTS (SELECT 1 FROM json_each(CASE WHEN seat.room_id=seat.group_id THEN json_extract(g.record,'$.members')
 ELSE (SELECT json_extract(th.value,'$.members') FROM json_each(g.record,'$.threads') th
 WHERE json_extract(th.value,'$.id')=seat.room_id) END) member
 WHERE json_extract(member.value,'$.botId')=seat.bot_id AND json_extract(member.value,'$.sessionId')=seat.member
 AND coalesce(json_extract(member.value,'$.stoppedThroughSequence'),0)<post.sequence)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_receipts WHERE operation=operation.operation_id)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_revocations WHERE session_id=h.session_id)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_resume r WHERE r.source_op=? AND r.op IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_resume prev_res JOIN bot_group_workspace_sessions s2 ON s2.session_id=prev_res.source
   WHERE prev_res.root=post.id AND s2.bot_id=seat.bot_id AND prev_res.op IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_stop_instances x WHERE x.ticket=h.ticket AND x.confirmed=0)
 AND NOT EXISTS(
   WITH RECURSIVE tree(session_id) AS (
     SELECT w.session_id FROM bot_group_workspace_workers w WHERE w.parent_session_id=h.session_id
     UNION
     SELECT w2.session_id FROM bot_group_workspace_workers w2 JOIN tree t ON w2.parent_session_id=t.session_id
   )
   SELECT 1 FROM tree
   WHERE NOT EXISTS (SELECT 1 FROM bot_workspace_stop_instances child WHERE child.ticket=h.ticket AND child.session=tree.session_id AND child.confirmed=1)
 )`)
    .get(operation, source, operation)
  if (stopRow?.ticket) {
    return stopRow.ticket
  }
  return db
    .prepare(`SELECT rv.ticket FROM bot_workspace_revocations rv
 JOIN bot_group_workspace_sessions seat ON seat.session_id=rv.session_id
 JOIN bot_workspace_restriction_tickets rs ON rs.group_id=seat.group_id AND rs.bot_id=seat.bot_id AND rs.ticket=rv.ticket AND rs.pending=0
 JOIN bot_workspace_stop_instances i ON i.ticket=rv.ticket AND i.session=rv.session_id AND i.confirmed=1
 JOIN bot_group_workspaces w ON w.group_id=seat.group_id AND w.target IS NOT NULL
 JOIN bot_groups g ON g.id=seat.group_id
 JOIN bot_group_operations operation ON operation.operation_id=?
 JOIN bot_group_messages post ON post.id=operation.message_id AND post.group_id=seat.group_id
 WHERE rv.session_id=?
 AND EXISTS (SELECT 1 FROM json_each(CASE WHEN seat.room_id=seat.group_id THEN json_extract(g.record,'$.members')
 ELSE (SELECT json_extract(th.value,'$.members') FROM json_each(g.record,'$.threads') th
 WHERE json_extract(th.value,'$.id')=seat.room_id) END) member
 WHERE json_extract(member.value,'$.botId')=seat.bot_id AND json_extract(member.value,'$.sessionId')=seat.member
 AND coalesce(json_extract(member.value,'$.stoppedThroughSequence'),0)<post.sequence)
 AND NOT EXISTS (SELECT 1 FROM json_each(coalesce(json_extract(w.target,'$.readOnlySeats'),'[]')) ro
   WHERE ro.value=seat.member OR ro.value IN (
     SELECT json_extract(m2.value,'$.sessionId') FROM json_each(json_extract(g.record,'$.members')) m2
     WHERE json_extract(m2.value,'$.botId')=seat.bot_id))
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_restrictions act_rst WHERE act_rst.group_id=seat.group_id AND act_rst.bot_id=seat.bot_id AND act_rst.pending=1)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_restriction_tickets act_tkt WHERE act_tkt.group_id=seat.group_id AND act_tkt.bot_id=seat.bot_id AND act_tkt.pending=1)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_room_holds rh WHERE rh.group_id=seat.group_id AND rh.room=seat.room_id AND (rh.bot='' OR rh.bot=seat.bot_id))
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_uncertain u WHERE u.bot=seat.bot_id)
 AND NOT EXISTS(SELECT 1 FROM bot_group_workspace_stops hs WHERE hs.bot_id=seat.bot_id AND hs.pending=1)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_receipts WHERE operation=operation.operation_id)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_resume r WHERE r.source_op=? AND r.op IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_resume prev_res JOIN bot_group_workspace_sessions s2 ON s2.session_id=prev_res.source
   WHERE prev_res.root=post.id AND s2.bot_id=seat.bot_id AND prev_res.op IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM bot_workspace_stop_instances x WHERE x.ticket=rv.ticket AND x.confirmed=0)
 AND NOT EXISTS(
   WITH RECURSIVE tree(session_id) AS (
     SELECT w.session_id FROM bot_group_workspace_workers w WHERE w.parent_session_id=rv.session_id
     UNION
     SELECT w2.session_id FROM bot_group_workspace_workers w2 JOIN tree t ON w2.parent_session_id=t.session_id
   )
   SELECT 1 FROM tree
   WHERE NOT EXISTS (SELECT 1 FROM bot_workspace_stop_instances child WHERE child.ticket=rv.ticket AND child.session=tree.session_id AND child.confirmed=1)
 )`)
    .get(operation, source, operation)?.ticket
}
