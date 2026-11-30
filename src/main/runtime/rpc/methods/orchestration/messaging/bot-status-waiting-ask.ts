// A status to a bot that is waiting on the sender is refused: the answer has to go as a reply,
// which wakes it, never as a note it may not read. An ask waits for 24 hours after it was sent,
// whatever was replied, unless the item it is about is closed.
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../../../../shared/bots/bot-item-note-runs'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import { BOT_ASK_WAIT_HOURS } from '../../../../../../shared/bots/bot-request-card'
import type { BotItemsRemote } from '../../../../../bots/bot-items-ops'
import type { BotItemRecord } from '../../../../../bots/bot-items-schema'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

type Ask = { id: string; purpose: string; record: string }

/** `bot item add --for` mail is `msg_item_` and the item's uid without its dashes. */
export function itemUidOfRequest(messageId: string | null): string | null {
  const hex = messageId?.startsWith(BOT_ITEM_MAIL_ID_PREFIX)
    ? messageId.slice(BOT_ITEM_MAIL_ID_PREFIX.length)
    : ''
  return /^[0-9a-f]{32}$/.test(hex)
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    : null
}

function chatHandles(sessionId: string): string {
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  return JSON.stringify([...new Set([sessionId, root])].map((id) => `orca_session_id:${id}`))
}

/** Asks from a peer bot to this chat or the Run it coordinates. */
function recentAsks(
  db: OrchestrationDb,
  askerBotId: string,
  askedBotId: string,
  sessionId: string
): Ask[] {
  const chats = chatHandles(sessionId)
  return db.db
    .prepare(
      `SELECT br.message_id AS id, br.purpose AS purpose, br.record AS record
         FROM bot_requests br JOIN messages m ON m.id = br.message_id
        WHERE br.from_bot_id = ? AND br.to_bot_id = ? AND br.purpose IN ('question', 'handoff')
          AND br.created_at >= datetime('now', ?)
          AND (m.to_handle IN (SELECT value FROM json_each(?))
            OR (m.to_handle = 'run:' || m.run_id AND EXISTS (
              SELECT 1 FROM run_coordinator_handles h
               WHERE h.run_id = m.run_id AND h.terminal_handle IN (SELECT value FROM json_each(?)))))
        ORDER BY m.sequence DESC`
    )
    .all(askerBotId, askedBotId, `-${BOT_ASK_WAIT_HOURS} hours`, chats, chats)
    .flatMap((row) =>
      typeof row.id === 'string' &&
      typeof row.purpose === 'string' &&
      typeof row.record === 'string'
        ? [{ id: row.id, purpose: row.purpose, record: row.record }]
        : []
    )
}

/** Each mailbox pair seeks one candidate, so a refusal needn't load older requests. */
function* siblingAsks(
  db: OrchestrationDb,
  botId: string,
  askerSessionId: string,
  sessionId: string
): Iterable<Ask> {
  const sender = chatHandles(askerSessionId)
  const recipient = chatHandles(sessionId)
  const cutoff = new Date(Date.now() - BOT_ASK_WAIT_HOURS * 60 * 60 * 1000).toISOString()
  const next = db.db.prepare(
    `WITH recipients(handle, run_id) AS (
       SELECT value, NULL FROM json_each(?3)
       UNION
       SELECT 'run:' || run_id, run_id FROM run_coordinator_handles
        WHERE terminal_handle IN (SELECT value FROM json_each(?3))
     )
     SELECT br.message_id AS id, br.purpose AS purpose, br.record AS record,
            m.created_at, m.sequence
       FROM json_each(?2) sender CROSS JOIN recipients target
       CROSS JOIN messages m ON m.sequence = (
         SELECT candidate.sequence
           FROM messages candidate INDEXED BY idx_messages_chat_request_pair
           CROSS JOIN bot_requests request ON request.message_id = candidate.id
          WHERE candidate.from_handle = sender.value AND candidate.to_handle = target.handle
            AND candidate.type IN ('question', 'handoff')
            AND substr(candidate.from_handle, 1, 16) = 'orca_session_id:'
            AND candidate.created_at >= datetime(?4)
            AND (candidate.created_at, candidate.sequence) < (?5, ?6)
            AND (target.run_id IS NULL OR candidate.run_id = target.run_id)
            AND request.from_bot_id = ?1 AND request.to_bot_id = ?1
            AND request.purpose IN ('question', 'handoff') AND request.created_at >= datetime(?4)
          ORDER BY candidate.created_at DESC, candidate.sequence DESC LIMIT 1
       )
       CROSS JOIN bot_requests br ON br.message_id = m.id
      ORDER BY m.created_at DESC, m.sequence DESC LIMIT 1`
  )
  let before = '9999-12-31 23:59:59'
  let sequence = Number.MAX_SAFE_INTEGER
  for (;;) {
    const row = next.get(botId, sender, recipient, cutoff, before, sequence)
    if (
      !row ||
      typeof row.id !== 'string' ||
      typeof row.purpose !== 'string' ||
      typeof row.record !== 'string' ||
      typeof row.created_at !== 'string' ||
      typeof row.sequence !== 'number'
    ) {
      return
    }
    before = row.created_at
    sequence = row.sequence
    yield { id: row.id, purpose: row.purpose, record: row.record }
  }
}

/** The item an ask is about: the one `bot item add --for` made, or the one `send --item` named. */
function askItemUid(ask: Ask): string | null {
  try {
    const parsed: unknown = JSON.parse(ask.record)
    const item = parsed && typeof parsed === 'object' && 'item' in parsed ? parsed.item : null
    return itemUidOfRequest(ask.id) ?? (typeof item === 'string' ? item : null)
  } catch {
    return itemUidOfRequest(ask.id)
  }
}

/** Refuses a status from the asked chat while the recipient's ask still waits. */
export async function assertNoWaitingAsk(
  db: OrchestrationDb,
  store: BotItemsRemote,
  asker: { id: string; name: string; sessionId: string | null },
  askedBotId: string,
  sessionId: string,
  /** The item the status names: a status about another item than the ask's doesn't answer it. */
  namedItem: BotItemRecord | null
): Promise<void> {
  const closedItems = new Set<string>()
  const asks = asker.sessionId
    ? siblingAsks(db, asker.id, asker.sessionId, sessionId)
    : recentAsks(db, asker.id, askedBotId, sessionId)
  for (const ask of asks) {
    const uid = askItemUid(ask)
    if (uid) {
      if (closedItems.has(uid) || (namedItem && namedItem.uid !== uid)) {
        continue
      }
      // A deleted item is as closed as a done one.
      const item = await store.get(uid)
      if (!item || !isOpenBotItemStatus(item.status)) {
        closedItems.add(uid)
        continue
      }
    }
    throw new OrchestrationError(
      'bot_ask_waiting',
      `${asker.name} is waiting on your answer to its ${ask.purpose} ${ask.id}, so nothing was sent. If this answers ${asker.name}, reply with \`orca orchestration reply --id ${ask.id} --body "..."\`. If it asks ${asker.name} to do something, send it as a handoff (\`--type handoff\`). If it's only FYI, there's nothing to send.`
    )
  }
}
