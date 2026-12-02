import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

/** A local child request sent by the turn that took `parent`; held until the child ends. */
export function linkBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  parent: { id: string; taker: string }
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegations (child_id, parent_id, parent_taker)
       SELECT ?1, ?2, ?3
       WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?2)
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?2)`
    )
    .run(childId, parent.id, parent.taker)
}

export function hasOpenBotRequestDelegation(db: OrchestrationDb, parentId: string): boolean {
  return Boolean(
    db.db
      .prepare(
        'SELECT 1 FROM bot_request_delegations WHERE parent_id = ? AND completed = 0 LIMIT 1'
      )
      .get(parentId)
  )
}

export function hasBotRequestDelegation(db: OrchestrationDb, parentId: string): boolean {
  return Boolean(
    db.db.prepare('SELECT 1 FROM bot_request_delegations WHERE parent_id = ? LIMIT 1').get(parentId)
  )
}

export function isBotRequestDelegatedChild(db: OrchestrationDb, childId: string): boolean {
  return Boolean(
    db.db
      .prepare('SELECT 1 FROM bot_request_delegations WHERE child_id = ? AND completed = 0')
      .get(childId)
  )
}

export function parentBotRequestOf(db: OrchestrationDb, childId: string): string | null {
  const row = db.db
    .prepare('SELECT parent_id FROM bot_request_delegations WHERE child_id = ?')
    .get(childId)
  return typeof row?.parent_id === 'string' ? row.parent_id : null
}

/** The child's outcome commits with the parent's pending decision, even if its mail is read later. */
export function completeBotRequestDelegation(db: OrchestrationDb, childId: string): void {
  const parent = db.db
    .prepare(
      `UPDATE bot_request_delegations SET completed = 1
       WHERE child_id = ? AND completed = 0
       RETURNING parent_id, parent_taker`
    )
    .get(childId)
  if (typeof parent?.parent_id !== 'string' || typeof parent.parent_taker !== 'string') {
    return
  }
  const { parent_id: id, parent_taker: taker } = parent
  db.db
    .prepare(
      `UPDATE bot_requests SET taken_by = COALESCE(taken_by, ?), awaiting = 1
       WHERE message_id = ? AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?)`
    )
    .run(taker, id, id)
  noteQuestionEdge({ kind: 'take', taker })
}

/** An older build can write a child's outcome without knowing about its parent. */
export function recoverLocalBotRequestDelegations(db: OrchestrationDb): void {
  runLifecycleWriteTransaction(db.db, 'recover_local_bot_delegations', () => {
    const settled = db.db
      .prepare(
        `SELECT d.child_id FROM bot_request_delegations d
         JOIN bot_request_outcomes o ON o.message_id = d.child_id
         WHERE d.completed = 0`
      )
      .all()
    for (const { child_id } of settled) {
      if (typeof child_id === 'string') {
        completeBotRequestDelegation(db, child_id)
      }
    }
  })
}

/** The wake is the exact reply or notice that committed with the child's outcome. */
export function recordBotRequestDelegationWake(
  db: OrchestrationDb,
  childId: string,
  messageId: string
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegation_wakes (message_id, parent_id)
       SELECT ?, parent_id FROM bot_request_delegations WHERE child_id = ?`
    )
    .run(messageId, childId)
}

export function botRequestOfMail(db: OrchestrationDb, messageId: string): string | null {
  const row = db.db
    .prepare(
      `SELECT COALESCE(
         (SELECT message_id FROM bot_requests WHERE message_id = ?1),
         (SELECT parent_id FROM bot_request_delegation_wakes WHERE message_id = ?1),
         (SELECT CASE WHEN json_valid(m.payload) THEN
            CASE WHEN json_extract(m.payload, '$.requestId') = d.child_id
              AND json_type(m.payload, '$.botAnswer') = 'object' THEN d.parent_id END
          END
          FROM messages m JOIN bot_request_delegations d ON d.child_id = m.reply_to
          JOIN bot_request_outcomes o ON o.message_id = d.child_id
          WHERE m.id = ?1 AND o.outcome = 'answered'
            AND NOT EXISTS (SELECT 1 FROM peer_mail_messages WHERE message_id = m.id))
       ) AS request_id`
    )
    .get(messageId)
  return typeof row?.request_id === 'string' ? row.request_id : null
}

/** Replies can keep coming while the parent is settled; keep the link for their attribution. */
export function closeBotRequestDelegations(db: OrchestrationDb, parentId: string): void {
  db.db
    .prepare(
      'UPDATE bot_request_delegations SET completed = 1 WHERE parent_id = ? AND completed = 0'
    )
    .run(parentId)
}

// A withdrawn handoff has no notice of its own. Its waiting parent still needs a decision.
export function dropDelegatedHandoffs(db: OrchestrationDb, ids: readonly string[]): void {
  const delegated = db.db.prepare(
    `SELECT 1 FROM bot_requests b JOIN bot_request_delegations d ON d.child_id = b.message_id
     WHERE b.message_id = ? AND b.purpose = 'handoff' AND d.completed = 0`
  )
  for (const id of ids) {
    if (delegated.get(id)) {
      db.recordBotRequestOutcome(id, 'dropped')
    }
  }
}
