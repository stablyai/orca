import type Database from '../../../../sqlite/sync-database'
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { mailTakerKey, sessionMailTaker } from '../messages/mail-taker'

const RELEASED_FUNCTION = 'orca_bot_delegation_released'

/** Mail any writer on this connection deletes (retention, reset, chat removal) releases the parent
 *  its child held, and drops links that name it. TEMP: it leaves the file's schema alone. */
export function installBotRequestDelegationCleanup(db: Database.Database): void {
  db.function(RELEASED_FUNCTION, (taker: unknown) => {
    if (typeof taker === 'string') {
      noteQuestionEdge({ kind: 'take', taker })
    }
    return null
  })
  db.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS orca_bot_delegation_mail_deleted
    AFTER DELETE ON main.messages
    WHEN EXISTS (SELECT 1 FROM bot_request_delegations WHERE child_id = OLD.id)
      OR EXISTS (SELECT 1 FROM bot_request_delegations WHERE parent_id = OLD.id)
      OR EXISTS (SELECT 1 FROM bot_request_delegation_wakes WHERE message_id = OLD.id)
      OR EXISTS (SELECT 1 FROM bot_request_delegation_wakes WHERE parent_id = OLD.id)
    BEGIN
      UPDATE bot_requests SET awaiting = 1, taken_by = COALESCE(taken_by,
          (SELECT parent_taker FROM bot_request_delegations WHERE child_id = OLD.id))
        WHERE message_id = (SELECT parent_id FROM bot_request_delegations
            WHERE child_id = OLD.id AND completed = 0)
          AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o
            WHERE o.message_id = bot_requests.message_id)
          AND NOT EXISTS (SELECT 1 FROM bot_request_delegations s
            WHERE s.parent_id = bot_requests.message_id AND s.completed = 0 AND s.child_id <> OLD.id);
      SELECT ${RELEASED_FUNCTION}(parent_taker) FROM bot_request_delegations
        WHERE child_id = OLD.id AND completed = 0;
      DELETE FROM bot_request_delegations WHERE child_id = OLD.id;
      DELETE FROM bot_request_delegations WHERE parent_id = OLD.id;
      DELETE FROM bot_request_delegation_wakes WHERE message_id = OLD.id;
      DELETE FROM bot_request_delegation_wakes WHERE parent_id = OLD.id;
    END;`)
}

/** A local child request sent by the turn that took `parent`; held until the child ends. */
export function linkBotRequestDelegation(
  db: OrchestrationDb,
  childId: string,
  parent: { id: string; taker: string }
): void {
  const linked = db.db
    .prepare(
      `INSERT OR IGNORE INTO bot_request_delegations (child_id, parent_id, parent_taker)
       SELECT ?1, ?2, ?3
       WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?2)
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?2)
         -- A paired computer's request keeps its own settlement.
         AND NOT EXISTS (SELECT 1 FROM peer_mail_messages WHERE message_id = ?2)`
    )
    .run(childId, parent.id, parent.taker).changes
  if (linked > 0) {
    // Held, it owes no notice until its last child ends, so the reconciler never reads it meanwhile.
    db.db
      .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
      .run(parent.id)
  }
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
  const link = db.db
    .prepare(
      'SELECT parent_id, parent_taker FROM bot_request_delegations WHERE child_id = ? AND completed = 0'
    )
    .get(childId)
  if (typeof link?.parent_id !== 'string' || typeof link.parent_taker !== 'string') {
    return
  }
  const { parent_id: id, parent_taker: taker } = link
  // Parent first: a crash before the link closes leaves it held, and startup recovery finishes it.
  db.db
    .prepare(
      `UPDATE bot_requests SET taken_by = COALESCE(taken_by, ?1), awaiting = 1
       WHERE message_id = ?2
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes WHERE message_id = ?2)
         AND NOT EXISTS (SELECT 1 FROM bot_request_delegations
           WHERE parent_id = ?2 AND completed = 0 AND child_id <> ?3)`
    )
    .run(taker, id, childId)
  db.db.prepare('UPDATE bot_request_delegations SET completed = 1 WHERE child_id = ?').run(childId)
  noteQuestionEdge({ kind: 'take', taker })
}

/** Run before the reconciler starts: an older build can settle, read or delete a child without
 *  knowing its parent. */
export function recoverBotRequestDelegations(db: OrchestrationDb): void {
  runLifecycleWriteTransaction(db.db, 'recover_local_bot_delegations', () => {
    // An older build's reset or retention removed the parent's mail.
    db.db
      .prepare(
        `DELETE FROM bot_request_delegations WHERE completed = 0
         AND NOT EXISTS (SELECT 1 FROM messages WHERE id = parent_id)`
      )
      .run()
    const open = db.db
      .prepare(
        `SELECT d.child_id, m.to_handle,
           EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = d.child_id) AS settled,
           m.read <> 0 AND b.taken_by IS NULL AS untaken
         FROM bot_request_delegations d
         LEFT JOIN messages m ON m.id = d.child_id
         LEFT JOIN bot_requests b ON b.message_id = d.child_id
         WHERE d.completed = 0`
      )
      .all()
    const stamp = db.db.prepare(
      'UPDATE bot_requests SET taken_by = ?, awaiting = 1 WHERE message_id = ? AND taken_by IS NULL'
    )
    for (const { child_id, to_handle, settled, untaken } of open) {
      if (typeof child_id !== 'string') {
        continue
      }
      if (settled === 1 || typeof to_handle !== 'string') {
        completeBotRequestDelegation(db, child_id)
      } else if (untaken === 1) {
        // Read by a build that recorded no taker: its chat took it, as this build's read would say.
        const session = to_handle.startsWith(SESSION_ADDRESS)
          ? to_handle.slice(SESSION_ADDRESS.length)
          : null
        const taker = session ? mailTakerKey(sessionMailTaker(session)) : null
        if (taker && stamp.run(taker, child_id).changes > 0) {
          noteQuestionEdge({ kind: 'take', taker })
        }
      }
    }
  })
}

const SESSION_ADDRESS = 'orca_session_id:'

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
