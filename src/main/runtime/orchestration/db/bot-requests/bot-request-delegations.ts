import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

export function linkBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  parent: { id: string; taker: string },
  peer?: { conversationId: string; delivery?: string; retryAt?: number }
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegations
         (child_id, parent_id, parent_taker, conversation_id, delivery, retry_at, peer_environment_id, peer_fingerprint)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, c.environment_id, c.peer_fingerprint
       FROM (SELECT 1) LEFT JOIN peer_mail_conversations c ON c.conversation_id = ?4
       WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?2)
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?2)`
    )
    .run(
      childId,
      parent.id,
      parent.taker,
      peer?.conversationId ?? null,
      peer?.delivery ?? null,
      peer?.retryAt ?? null
    )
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
export function completeBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  conversationId?: string
): void {
  const parent = db.db
    .prepare(
      `UPDATE bot_request_delegations SET completed = 1, delivery = NULL, retry_at = NULL
       WHERE child_id = ? AND completed = 0 AND conversation_id IS ?
       RETURNING parent_id, parent_taker`
    )
    .get(childId, conversationId ?? null)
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

export function confirmPeerBotRequestDelegation(db: OrchestrationDb, childId: string): void {
  db.db
    .prepare(
      'UPDATE bot_request_delegations SET delivery = NULL, retry_at = NULL WHERE child_id = ?'
    )
    .run(childId)
}

export function completePeerBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  conversationId: string,
  wakeId?: string
): void {
  runLifecycleWriteTransaction(db.db, 'complete_peer_bot_delegation', () => {
    completeBotRequestDelegation(db, childId, conversationId)
    if (wakeId) {
      recordBotRequestDelegationWake(db, childId, wakeId, conversationId)
    }
  })
}

/** An older build can write a local child's outcome without knowing about its parent. */
export function recoverLocalBotRequestDelegations(db: OrchestrationDb): void {
  runLifecycleWriteTransaction(db.db, 'recover_local_bot_delegations', () => {
    const settled = db.db
      .prepare(
        `SELECT d.child_id FROM bot_request_delegations d
       JOIN bot_request_outcomes o ON o.message_id = d.child_id
       WHERE d.conversation_id IS NULL AND d.completed = 0`
      )
      .all()
    for (const { child_id } of settled) {
      if (typeof child_id === 'string') {
        completeBotRequestDelegation(db, child_id)
      }
    }
  })
}

export function completeUnpairedBotRequestDelegations(
  db: OrchestrationDb,
  environmentId: string,
  pairing: string | null
): void {
  const open = `SELECT child_id, conversation_id FROM bot_request_delegations
    WHERE peer_environment_id = ?1 AND completed = 0`
  // Equality seeks past unrelated history. Disjoint ranges also skip the current pairing on every pull.
  const pending =
    pairing === null
      ? db.db.prepare(open).all(environmentId)
      : db.db
          .prepare(`${open} AND peer_fingerprint < ?2 UNION ALL ${open} AND peer_fingerprint > ?2`)
          .all(environmentId, pairing)
  for (const { child_id, conversation_id } of pending) {
    if (typeof child_id === 'string' && typeof conversation_id === 'string') {
      completePeerBotRequestDelegation(db, child_id, conversation_id)
    }
  }
}

/** The wake is the exact reply or notice that committed with the child's outcome. */
export function recordBotRequestDelegationWake(
  db: OrchestrationDb,
  childId: string,
  messageId: string,
  conversationId?: string
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegation_wakes (message_id, parent_id)
       SELECT ?, parent_id FROM bot_request_delegations WHERE child_id = ? AND conversation_id IS ?`
    )
    .run(messageId, childId, conversationId ?? null)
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
          WHERE m.id = ?1 AND d.conversation_id IS NULL AND o.outcome = 'answered'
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
      `UPDATE bot_request_delegations SET completed = 1, delivery = NULL, retry_at = NULL
     WHERE parent_id = ? AND completed = 0`
    )
    .run(parentId)
}

// A withdrawn handoff has no notice of its own. Its waiting parent still needs a decision.
export function dropDelegatedHandoffs(db: OrchestrationDb, ids: readonly string[]): void {
  const handoff = db.db.prepare(
    `SELECT
       EXISTS (SELECT 1 FROM peer_mail_messages p JOIN peer_mail_conversations c
         ON c.conversation_id = p.conversation_id WHERE p.message_id = ?1 AND c.role = 'peer') AS paired,
       EXISTS (SELECT 1 FROM bot_request_delegations WHERE child_id = ?1 AND completed = 0) AS delegated
     FROM bot_requests WHERE message_id = ?1 AND purpose = 'handoff'`
  )
  for (const id of ids) {
    const request = handoff.get(id)
    if (request?.paired === 1) {
      const taker = 'dropped:withdrawn'
      db.db
        .prepare(
          `UPDATE bot_requests SET taken_by = ?, awaiting = 1 WHERE message_id = ?
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?)`
        )
        .run(taker, id, id)
      noteQuestionEdge({ kind: 'take', taker })
    } else if (request?.delegated === 1) {
      db.recordBotRequestOutcome(id, 'dropped')
    }
  }
}
