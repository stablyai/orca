import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { getRemotePlacement, type RemotePlacementRow } from './remote-placement-hold'

export type RemotePlacementSend = {
  taskId: string
  requestKey: string
  conversationId: string
  sendAttempt: number
}

function seedLegacySends(db: OrchestrationDb, placement: RemotePlacementRow): void {
  const known = db.db
    .prepare(
      `SELECT 1 FROM remote_placement_send_attempts WHERE task_id=? AND conversation_id=? AND request_key=? LIMIT 1`
    )
    .get(placement.task_id, placement.conversation_id, placement.request_key)
  if (known) {
    return
  }
  const insert = db.db.prepare(`INSERT OR IGNORE INTO remote_placement_send_attempts
    (task_id,conversation_id,request_key,send_attempt,state) VALUES(?,?,?,?,?)`)
  insert.run(
    placement.task_id,
    placement.conversation_id,
    placement.request_key,
    placement.send_attempt,
    placement.never_sent_at === null ? 'sent' : 'refused'
  )
  if (placement.send_attempt > 1 && placement.never_sent_at === null) {
    insert.run(placement.task_id, placement.conversation_id, placement.request_key, 0, 'sent')
  }
}

export function prepareRemotePlacementSend(
  db: OrchestrationDb,
  taskId: string,
  prior?: RemotePlacementRow,
  createdTask = false
): number {
  if (prior) {
    seedLegacySends(db, prior)
  }
  const placement = getRemotePlacement(db, taskId)!
  if (createdTask) {
    db.db
      .prepare(`INSERT OR IGNORE INTO remote_start_created_tasks(task_id,conversation_id,request_key)
      VALUES(?,?,?)`)
      .run(taskId, placement.conversation_id, placement.request_key)
  }
  let attempt = placement.send_attempt
  if (!prior) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the aggregate always returns one numeric row.
    const last = db.db
      .prepare(`SELECT COALESCE(MAX(send_attempt),0) AS attempt FROM remote_placement_send_attempts
      WHERE task_id=? AND conversation_id=? AND request_key=?`)
      .get(taskId, placement.conversation_id, placement.request_key) as { attempt: number }
    attempt = last.attempt + 1
    db.db
      .prepare('UPDATE remote_placements SET send_attempt=? WHERE task_id=?')
      .run(attempt, taskId)
  }
  db.db
    .prepare(`INSERT INTO remote_placement_send_attempts
    (task_id,conversation_id,request_key,send_attempt,state) VALUES(?,?,?,?,'prepared')`)
    .run(taskId, placement.conversation_id, placement.request_key, attempt)
  return attempt
}

export function assertRemotePlacementSend(
  db: OrchestrationDb,
  identity: RemotePlacementSend
): void {
  const updated = db.db
    .prepare(`UPDATE remote_placement_send_attempts SET state='sent'
    WHERE task_id=? AND conversation_id=? AND request_key=? AND send_attempt=? AND state IN ('prepared','sent')
    AND EXISTS(SELECT 1 FROM remote_placements p WHERE p.task_id=? AND p.conversation_id=?
      AND p.request_key=? AND p.send_attempt=?)`)
    .run(
      identity.taskId,
      identity.conversationId,
      identity.requestKey,
      identity.sendAttempt,
      identity.taskId,
      identity.conversationId,
      identity.requestKey,
      identity.sendAttempt
    )
  if (updated.changes !== 1) {
    throw new OrchestrationError(
      'consumer_fenced',
      'This remote start was superseded or released before it could be sent. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

export function refuseRemotePlacementSend(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  sendAttempt: number,
  conversationId?: string
): { createdByStart: boolean } | null {
  const placement = getRemotePlacement(db, taskId)
  const conversation = conversationId ?? placement?.conversation_id
  if (!conversation) {
    return null
  }
  if (placement?.request_key === requestKey && placement.conversation_id === conversation) {
    seedLegacySends(db, placement)
  }
  db.db
    .prepare(`UPDATE remote_placement_send_attempts SET state='refused', refused_at=COALESCE(refused_at,?)
    WHERE task_id=? AND conversation_id=? AND request_key=? AND send_attempt=?`)
    .run(Date.now(), taskId, conversation, requestKey, sendAttempt)
  if (
    !placement ||
    placement.conversation_id !== conversation ||
    placement.request_key !== requestKey
  ) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EXISTS yields 0 or 1 in this single-column row.
  const releasable = db.db
    .prepare(`SELECT EXISTS(SELECT 1 FROM remote_start_created_tasks created
      WHERE created.task_id=latest.task_id AND created.conversation_id=latest.conversation_id
      AND created.request_key=latest.request_key) AS created_by_start
    FROM remote_placement_send_attempts latest
    WHERE latest.task_id=? AND latest.conversation_id=? AND latest.request_key=?
    AND latest.send_attempt=? AND latest.state='refused'
    AND NOT EXISTS(SELECT 1 FROM remote_placement_send_attempts pending
      WHERE pending.task_id=latest.task_id AND pending.conversation_id=latest.conversation_id
      AND pending.request_key=latest.request_key AND pending.state='sent')`)
    .get(taskId, conversation, requestKey, placement.send_attempt) as
    | { created_by_start: number }
    | undefined
  return releasable ? { createdByStart: releasable.created_by_start === 1 } : null
}
