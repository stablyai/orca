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

/** Asks between these two chats in the wait window, newest first. The asked chat's mail may be
 *  stored under the Run it coordinates. */
function recentAsks(
  db: OrchestrationDb,
  asker: { id: string; sessionId: string },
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
          AND m.from_handle IN (SELECT value FROM json_each(?))
          AND (m.to_handle IN (SELECT value FROM json_each(?))
            OR (m.to_handle = 'run:' || m.run_id AND EXISTS (
              SELECT 1 FROM run_coordinator_handles h
               WHERE h.run_id = m.run_id AND h.terminal_handle IN (SELECT value FROM json_each(?)))))
        ORDER BY m.sequence DESC`
    )
    .all(
      asker.id,
      askedBotId,
      `-${BOT_ASK_WAIT_HOURS} hours`,
      chatHandles(asker.sessionId),
      chats,
      chats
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

/** Refuses a status from the asked chat while the receiving chat's ask still waits. */
export async function assertNoWaitingAsk(
  db: OrchestrationDb,
  store: BotItemsRemote,
  asker: { id: string; name: string; sessionId: string },
  askedBotId: string,
  sessionId: string,
  /** The item the status names: a status about another item than the ask's doesn't answer it. */
  namedItem: BotItemRecord | null
): Promise<void> {
  for (const ask of recentAsks(db, asker, askedBotId, sessionId)) {
    const uid = askItemUid(ask)
    if (uid) {
      if (namedItem && namedItem.uid !== uid) {
        continue
      }
      // A deleted item is as closed as a done one.
      const item = await store.get(uid)
      if (!item || !isOpenBotItemStatus(item.status)) {
        continue
      }
    }
    throw new OrchestrationError(
      'bot_ask_waiting',
      `${asker.name} is waiting on your answer to its ${ask.purpose} ${ask.id}, so nothing was sent. If this answers ${asker.name}, reply with \`orca orchestration reply --id ${ask.id} --body "..."\`. If it asks ${asker.name} to do something, send it as a handoff (\`--type handoff\`). If it's only FYI, there's nothing to send.`
    )
  }
}
