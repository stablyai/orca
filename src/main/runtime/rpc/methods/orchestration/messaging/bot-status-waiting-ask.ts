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

/** Asks to this chat in the wait window, newest first. Chats of the same bot also match the asker
 *  by address. The asked chat's mail may be stored under the Run it coordinates. */
function recentAsks(
  db: OrchestrationDb,
  asker: { id: string; sessionId: string | null },
  askedBotId: string,
  sessionId: string
): Ask[] {
  const chats = chatHandles(sessionId)
  // Siblings share a bot pair, so seek their exact mailbox pair.
  const from = asker.sessionId
    ? 'messages m INDEXED BY idx_messages_chat_request_pair CROSS JOIN bot_requests br ON br.message_id = m.id'
    : 'bot_requests br JOIN messages m ON m.id = br.message_id'
  const mailboxes = asker.sessionId
    ? `AND m.from_handle IN (SELECT value FROM json_each(?5))
       AND m.to_handle IN (
         SELECT value FROM json_each(?4)
         UNION
         SELECT 'run:' || run_id FROM run_coordinator_handles
          WHERE terminal_handle IN (SELECT value FROM json_each(?4))
       )
       AND (m.to_handle NOT GLOB 'run:*' OR m.to_handle = 'run:' || m.run_id)
       AND m.type IN ('question', 'handoff') AND m.from_handle GLOB 'orca_session_id:*'
       AND julianday(m.created_at) >= julianday('now', ?3)`
    : `AND (m.to_handle IN (SELECT value FROM json_each(?4))
           OR (m.to_handle = 'run:' || m.run_id AND EXISTS (
             SELECT 1 FROM run_coordinator_handles h
              WHERE h.run_id = m.run_id AND h.terminal_handle IN (SELECT value FROM json_each(?4)))))`
  return db.db
    .prepare(
      `SELECT br.message_id AS id, br.purpose AS purpose, br.record AS record
         FROM ${from}
        WHERE br.from_bot_id = ?1 AND br.to_bot_id = ?2 AND br.purpose IN ('question', 'handoff')
          AND br.created_at >= datetime('now', ?3)
          ${mailboxes}
        ORDER BY m.sequence DESC`
    )
    .all(
      asker.id,
      askedBotId,
      `-${BOT_ASK_WAIT_HOURS} hours`,
      chats,
      ...(asker.sessionId ? [chatHandles(asker.sessionId)] : [])
    )
    .flatMap((row) =>
      typeof row.id === 'string' &&
      typeof row.purpose === 'string' &&
      typeof row.record === 'string'
        ? [{ id: row.id, purpose: row.purpose, record: row.record }]
        : []
    )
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
  for (const ask of recentAsks(db, asker, askedBotId, sessionId)) {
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
