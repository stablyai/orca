// Open local outgoing bot-request holds: O(log N) lookup by sender session + sequence, turn-shared
// unread-reply check, and lazy per-session downgrade pruning on the active-only holds table.
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { mailTakerKey, sessionMailTaker } from '../messages/mail-taker'

/** Highest message sequence of an open local outgoing handoff/question from `sessionId`, or null. */
export function latestOpenOutgoingLocalBotRequestSequence(
  this: OrchestrationDb,
  sessionId: string
): number | null {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  const peek = this.db.prepare(
    `SELECT h.open_sequence AS seq, m.id AS msg_id, o.message_id AS settled
       FROM bot_request_open_holds h INDEXED BY idx_bot_request_open_holds_session
       LEFT JOIN messages m ON m.id = h.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = h.message_id
      WHERE h.from_session = ?1
      ORDER BY h.open_sequence DESC
      LIMIT 1`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open_sequence is INTEGER|NULL, ids TEXT|NULL.
  let row = peek.get(root) as
    | { seq: number | null; msg_id: string | null; settled: string | null }
    | undefined
  if (row && (row.settled !== null || row.msg_id === null)) {
    // Only reachable after a version downgrade left settled/orphan rows behind: prune this session once.
    this.db
      .prepare(
        `DELETE FROM bot_request_open_holds
          WHERE from_session = ?1
            AND (
              EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_request_open_holds.message_id)
              OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_request_open_holds.message_id)
            )`
      )
      .run(root)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same statement shape as above.
    row = peek.get(root) as
      | { seq: number | null; msg_id: string | null; settled: string | null }
      | undefined
  }
  return row && row.settled === null && row.msg_id !== null && typeof row.seq === 'number'
    ? row.seq
    : null
}

/** Mailboxes where a chat session receives replies: its current/root session address and bound Runs. */
export function sessionMailboxHandles(
  db: OrchestrationDb,
  sessionId: string,
  root = createChatOrcaSessionIdResolver()(sessionId)
): string[] {
  const ids = [...new Set([sessionId, root])]
  const runs = ids.flatMap((id) =>
    isOrcaSessionId(id)
      ? db
          .runsBoundToCoordinator({ orcaSessionId: id, paneKey: null, terminalHandle: null })
          .map((run) => `run:${run.id}`)
      : []
  )
  return [...ids.map((id) => `orca_session_id:${id}`), ...runs]
}

/** Open and unread-reply hold state for parents in `[minAfterSequence, maxAfterSequence]`. */
export function outgoingLocalBotRequestHold(
  db: OrchestrationDb,
  sessionId: string,
  minAfterSequence: number,
  maxAfterSequence = minAfterSequence,
  unreadMailboxes?: readonly string[]
): { holdSeq: number | null; openSeq: number | null; unreadHeld: boolean } {
  const openSeq = db.latestOpenOutgoingLocalBotRequestSequence(sessionId)
  if (openSeq !== null && openSeq > maxAfterSequence) {
    return { holdSeq: openSeq, openSeq, unreadHeld: false }
  }
  const root = createChatOrcaSessionIdResolver()(sessionId)
  const baseHandles = sessionMailboxHandles(db, sessionId, root)
  const targetMailboxes = unreadMailboxes ?? baseHandles
  if (targetMailboxes.length === 0) {
    return { holdSeq: openSeq, openSeq, unreadHeld: false }
  }
  const senderHandles = unreadMailboxes
    ? [...new Set([...baseHandles, ...unreadMailboxes])]
    : baseHandles
  const placeholders = senderHandles.map(() => '?').join(',')
  const floor = openSeq !== null ? Math.max(minAfterSequence, openSeq) : minAfterSequence
  // Each unread status resolves the answered request by PK (payload requestId, else thread_id).
  const stmt = db.db.prepare(
    `SELECT MAX(req.sequence) AS seq
       FROM messages m INDEXED BY idx_messages_unread_current_inbox_type
       CROSS JOIN messages req ON req.id = COALESCE(
         CASE
           WHEN json_valid(m.payload) THEN COALESCE(
             json_extract(m.payload, '$.requestId'),
             json_extract(m.payload, '$.botRequestNotice.requestId')
           )
         END,
         m.thread_id
       )
       CROSS JOIN bot_requests br ON br.message_id = req.id
      WHERE m.to_handle = ?
        AND m.type = 'status'
        AND m.sequence > ?
        AND m.read = 0
        AND m.delivery_contract = 'current_delivery'
        AND req.from_handle IN (${placeholders})
        AND req.sequence > ?
        AND br.purpose IN ('handoff', 'question')`
  )
  let best = openSeq
  let unreadHeld = false
  for (const handle of targetMailboxes) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MAX(req.sequence) is INTEGER|NULL.
    const row = stmt.get(handle, floor, ...senderHandles, floor) as
      | { seq: number | null }
      | undefined
    if (typeof row?.seq === 'number' && (best === null || row.seq > best)) {
      best = row.seq
      unreadHeld = true
    }
  }
  return { holdSeq: best, openSeq, unreadHeld }
}

/** Highest outgoing local child request sequence holding any parent in `[minAfterSequence, maxAfterSequence]`,
 *  checking both open requests and unread replies/notices once per turn. */
export function latestOutgoingLocalBotRequestHoldSequence(
  this: OrchestrationDb,
  sessionId: string,
  minAfterSequence: number,
  maxAfterSequence = minAfterSequence
): number | null {
  return outgoingLocalBotRequestHold(this, sessionId, minAfterSequence, maxAfterSequence).holdSeq
}

/** Whether `sessionId` has an open local outgoing handoff/question sent after `afterSequence`,
 *  or (when `includeUnreadReply`) an unread reply/notice from one already waiting in its mailboxes. */
export function hasOpenOutgoingLocalBotRequest(
  this: OrchestrationDb,
  sessionId: string,
  afterSequence: number,
  includeUnreadReply = false
): boolean {
  const holdSeq = includeUnreadReply
    ? this.latestOutgoingLocalBotRequestHoldSequence(sessionId, afterSequence)
    : this.latestOpenOutgoingLocalBotRequestSequence(sessionId)
  return holdSeq !== null && holdSeq > afterSequence
}

/** Open handoffs not held by any newer local child bot request or unread reply (computed once per turn). */
export function unheldBotRequestMessages(
  db: OrchestrationDb,
  sessionId: string,
  openIds: readonly string[]
): MessageRow[] {
  const openMessages = openIds.flatMap((id) => {
    const message = db.getMessageById(id)
    return message ? [message] : []
  })
  if (openMessages.length === 0) {
    return []
  }
  let minSeq = openMessages[0]!.sequence
  let maxSeq = minSeq
  for (const message of openMessages) {
    if (message.sequence < minSeq) {
      minSeq = message.sequence
    }
    if (message.sequence > maxSeq) {
      maxSeq = message.sequence
    }
  }
  const holdSeq = db.latestOutgoingLocalBotRequestHoldSequence(sessionId, minSeq, maxSeq)
  return holdSeq === null ? openMessages : openMessages.filter((m) => m.sequence >= holdSeq)
}

/** Exact mailbox handles belonging to `onlyTo` (its current/root session and bound/retired Runs),
 *  or undefined when dropping requests for the whole bot. */
export function dropTargetHandles(
  db: OrchestrationDb,
  onlyTo: string | undefined,
  retiredRunHandles: readonly string[] = []
): string[] | undefined {
  if (!onlyTo) {
    return undefined
  }
  const root = createChatOrcaSessionIdResolver()(onlyTo)
  const sessionIds = [...new Set([onlyTo, root])]
  const handles = new Set<string>(retiredRunHandles)
  for (const sessionId of sessionIds) {
    handles.add(sessionId)
    if (!sessionId.startsWith('orca_session_id:')) {
      handles.add(`orca_session_id:${sessionId}`)
    }
    if (isOrcaSessionId(sessionId)) {
      for (const run of db.runsBoundToCoordinator({
        orcaSessionId: sessionId,
        paneKey: null,
        terminalHandle: null
      })) {
        handles.add(`run:${run.id}`)
      }
    }
  }
  return [...handles]
}

/** Drops outgoing open-hold markers owned by a deleted or replaced chat session. */
export function clearOpenBotRequestsFromSession(this: OrchestrationDb, sessionId: string): void {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  this.db
    .prepare(
      `DELETE FROM bot_request_open_holds
        WHERE from_session IN (?, ?) AND handoff_to_bot IS NULL AND handoff_taken_by IS NULL`
    )
    .run(sessionId, root)
  this.db
    .prepare(
      `UPDATE bot_request_open_holds
          SET from_session = NULL, open_sequence = NULL
        WHERE from_session IN (?, ?)`
    )
    .run(sessionId, root)
}

/** Drops outgoing open-hold markers owned by a deleted bot across all of its chats. */
export function clearOpenBotRequestsFromBot(this: OrchestrationDb, botId: string): void {
  this.db
    .prepare(
      `DELETE FROM bot_request_open_holds INDEXED BY idx_bot_request_open_holds_from_bot
        WHERE from_session IS NOT NULL AND from_bot_id = ?
          AND handoff_to_bot IS NULL AND handoff_taken_by IS NULL`
    )
    .run(botId)
  this.db
    .prepare(
      `UPDATE bot_request_open_holds INDEXED BY idx_bot_request_open_holds_from_bot
          SET from_session = NULL, open_sequence = NULL
        WHERE from_session IS NOT NULL AND from_bot_id = ?`
    )
    .run(botId)
}

/** Clears outgoing open holds after a chat replacement, chat deletion, or whole-bot deletion. */
export function clearOpenBotRequestsOnDrop(
  db: OrchestrationDb,
  botId: string,
  why: 'paused' | 'deleted' | 'new-chat' | 'chat-deleted',
  onlyTo: string | undefined
): void {
  if (why === 'paused') {
    return
  }
  if (onlyTo) {
    db.clearOpenBotRequestsFromSession(onlyTo)
  } else if (why === 'deleted') {
    db.clearOpenBotRequestsFromBot(botId)
  }
}

/** Open read handoffs abandoned by a deleted/replaced chat or deleted bot, surviving cross-bot Run rebinding. */
export function abandonedReadBotHandoffs(
  db: OrchestrationDb,
  botId: string,
  why: 'paused' | 'deleted' | 'new-chat' | 'chat-deleted',
  onlyTo: string | undefined,
  extraTakerSessions: readonly string[] | undefined,
  liveBots: readonly { id: string; chatSessionId?: string | null }[],
  ownerBotOfSession: (sessionId: string) => string | null
): MessageRow[] {
  if (why === 'paused') {
    return []
  }
  const takenBy = onlyTo ? mailTakerKey(sessionMailTaker(onlyTo)) : undefined
  const extraTakers = extraTakerSessions?.map((s) => mailTakerKey(sessionMailTaker(s)))
  const homeBotBySession = new Map<string, string>()
  if (!onlyTo) {
    const resolveRoot = createChatOrcaSessionIdResolver()
    for (const bot of liveBots) {
      if (bot.chatSessionId) {
        homeBotBySession.set(bot.chatSessionId, bot.id)
        const root = resolveRoot(bot.chatSessionId)
        if (root !== bot.chatSessionId && !homeBotBySession.has(root)) {
          homeBotBySession.set(root, bot.id)
        }
      }
    }
  }
  const resolvedOwnerBySession = new Map<string, string | null>()
  return db.listOpenReadBotHandoffs(botId, takenBy, extraTakers).flatMap((row) => {
    if (!onlyTo && row.takenBy?.startsWith('session:')) {
      const sessionId = row.takenBy.slice('session:'.length)
      let ownerId = resolvedOwnerBySession.get(sessionId)
      if (ownerId === undefined) {
        ownerId = ownerBotOfSession(sessionId) ?? homeBotBySession.get(sessionId) ?? null
        resolvedOwnerBySession.set(sessionId, ownerId)
      }
      if (ownerId && ownerId !== botId) {
        return []
      }
    }
    return [row.message]
  })
}
