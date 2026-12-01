import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

export function linkBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  parent: { id: string; taker: string },
  peer?: { conversationId: string; confirming?: true }
): void {
  db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegations
         (child_id, parent_id, parent_taker, conversation_id, confirming)
       SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?)`
    )
    .run(
      childId,
      parent.id,
      parent.taker,
      peer?.conversationId ?? null,
      peer?.confirming ? 1 : null,
      parent.id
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
  return parentBotRequestOf(db, childId) !== null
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
      `UPDATE bot_request_delegations SET completed = 1, confirming = NULL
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
    .prepare('UPDATE bot_request_delegations SET confirming = NULL WHERE child_id = ?')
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

export function recoverUnconfirmedBotRequestDelegations(db: OrchestrationDb): void {
  const pending = db.db
    .prepare('SELECT child_id, conversation_id FROM bot_request_delegations WHERE confirming = 1')
    .all()
  for (const { child_id, conversation_id } of pending) {
    if (typeof child_id === 'string' && typeof conversation_id === 'string') {
      completePeerBotRequestDelegation(db, child_id, conversation_id)
    }
  }
}

export function completeUnpairedBotRequestDelegations(
  db: OrchestrationDb,
  environmentId: string,
  pairing: string | null
): void {
  const pending = db.db
    .prepare(
      `SELECT child_id, d.conversation_id FROM peer_mail_conversations c
       JOIN bot_request_delegations d ON d.conversation_id = c.conversation_id
       WHERE c.role = 'home' AND c.environment_id = ?1
         AND (?2 IS NULL OR c.peer_fingerprint <> ?2) AND d.completed = 0`
    )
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
      `UPDATE bot_request_delegations SET wake_message_id = ?
       WHERE child_id = ? AND conversation_id IS ? AND completed = 1 AND wake_message_id IS NULL`
    )
    .run(messageId, childId, conversationId ?? null)
}

export function botRequestOfMail(db: OrchestrationDb, messageId: string): string | null {
  const row = db.db
    .prepare(
      `SELECT COALESCE(
         (SELECT message_id FROM bot_requests WHERE message_id = ?1),
         (SELECT parent_id FROM bot_request_delegations WHERE wake_message_id = ?1)
       ) AS request_id`
    )
    .get(messageId)
  return typeof row?.request_id === 'string' ? row.request_id : null
}

export function clearBotRequestDelegations(db: OrchestrationDb, parentId: string): void {
  db.db.prepare('DELETE FROM bot_request_delegations WHERE parent_id = ?').run(parentId)
}

// A withdrawn handoff has no notice of its own. Its waiting parent still needs a decision.
export function dropDelegatedHandoffs(db: OrchestrationDb, ids: readonly string[]): void {
  for (const id of ids) {
    if (db.getBotRequest(id)?.purpose !== 'handoff') {
      continue
    }
    const peer = db.getPeerMailMessage(id)
    if (peer && db.getPeerMailConversation(peer.conversation_id)?.role === 'peer') {
      const taker = 'dropped:withdrawn'
      db.db
        .prepare(
          `UPDATE bot_requests SET taken_by = ?, awaiting = 1 WHERE message_id = ?
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?)`
        )
        .run(taker, id, id)
      noteQuestionEdge({ kind: 'take', taker })
    } else if (isBotRequestDelegatedChild(db, id)) {
      db.recordBotRequestOutcome(id, 'dropped')
    }
  }
}
