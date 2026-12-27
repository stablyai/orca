// A status to a bot that is waiting on the sender is refused: the answer has to go as a reply,
// which wakes it, never as a note it may not read. An ask waits for 24 hours after it was sent,
// whatever was replied, unless the item it is about is closed. Once answered, a worker's ask no
// longer holds a status, and a question naming no item no longer holds one sent with `--item`.
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../../../../shared/bots/items/bot-item-note-runs'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/items/bot-items'
import { BOT_ASK_WAIT_HOURS } from '../../../../../../shared/bots/requests/bot-request-card'
import { quotePosixDoubleQuotedUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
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

export function chatHandles(sessionId: string): string[] {
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  return [...new Set([sessionId, root])].map((id) => `orca_session_id:${id}`)
}

export function sessionMailboxes(db: OrchestrationDb, handles: readonly string[]): string[] {
  const ids = handles.map((handle) => handle.slice(ORCA_SESSION_ADDRESS_PREFIX.length))
  const runs = ids.flatMap((id) =>
    isOrcaSessionId(id)
      ? db.runs
          .runsBoundToCoordinator({ orcaSessionId: id, paneKey: null, terminalHandle: null })
          .map((run) => `run:${run.id}`)
      : []
  )
  return [...handles, ...runs]
}

/** Asks from a peer bot to this chat or the Run it coordinates. */
function recentAsks(
  db: OrchestrationDb,
  askerBotId: string,
  askedBotId: string,
  sessionId: string
): Ask[] {
  const chats = JSON.stringify(chatHandles(sessionId))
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

type SiblingAskCursor = {
  from: string
  to: string
  id: string
  createdAt: string
  sequence: number
}

function newestFirst(a: SiblingAskCursor, b: SiblingAskCursor): number {
  if (a.createdAt === b.createdAt) {
    return b.sequence - a.sequence
  }
  return a.createdAt > b.createdAt ? -1 : 1
}

/** Asks from a sibling chat to this chat or a Run it coordinates now: one index seek per asker address and mailbox. */
function* siblingAsks(
  db: OrchestrationDb,
  botId: string,
  askerSessionId: string,
  sessionId: string
): Iterable<Ask> {
  const targets = sessionMailboxes(db, chatHandles(sessionId))
  const cutoff = new Date(Date.now() - BOT_ASK_WAIT_HOURS * 60 * 60 * 1000).toISOString()
  const next = db.db.prepare(
    `SELECT m.id, m.created_at, m.sequence
       FROM messages m INDEXED BY idx_messages_chat_request_pair
       CROSS JOIN bot_requests br ON br.message_id = m.id
      WHERE m.from_handle = ?2 AND m.to_handle = ?3
        AND m.type IN ('question', 'handoff') AND substr(m.from_handle, 1, 16) = 'orca_session_id:'
        AND m.created_at >= datetime(?4) AND (m.created_at, m.sequence) < (?5, ?6)
        AND br.from_bot_id = ?1 AND br.to_bot_id = ?1 AND br.purpose IN ('question', 'handoff')
        AND br.created_at >= datetime(?4)
      ORDER BY m.created_at DESC, m.sequence DESC LIMIT 1`
  )
  const requestById = db.db.prepare('SELECT purpose, record FROM bot_requests WHERE message_id = ?')
  const read = (
    from: string,
    to: string,
    before = '9999-12-31 23:59:59',
    sequence = Number.MAX_SAFE_INTEGER
  ): SiblingAskCursor | null => {
    const row = next.get(botId, from, to, cutoff, before, sequence)
    if (
      !row ||
      typeof row.id !== 'string' ||
      typeof row.created_at !== 'string' ||
      typeof row.sequence !== 'number'
    ) {
      return null
    }
    return { from, to, id: row.id, createdAt: row.created_at, sequence: row.sequence }
  }
  const cursors: SiblingAskCursor[] = []
  for (const from of chatHandles(askerSessionId)) {
    for (const to of targets) {
      const cursor = read(from, to)
      if (cursor) {
        cursors.push(cursor)
      }
    }
  }
  while (cursors.length > 0) {
    const cursor = cursors.sort(newestFirst).shift()!
    const request = requestById.get(cursor.id)
    if (typeof request?.purpose === 'string' && typeof request.record === 'string') {
      yield { id: cursor.id, purpose: request.purpose, record: request.record }
    }
    const after = read(cursor.from, cursor.to, cursor.createdAt, cursor.sequence)
    if (after) {
      cursors.push(after)
    }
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

/** The answer to a worker's ask goes to that worker, so once answered its bot's chat waits on nothing. */
function askFromWorker(ask: Ask): boolean {
  try {
    const parsed: unknown = JSON.parse(ask.record)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'fromWorker' in parsed &&
      parsed.fromWorker === true
    )
  } catch {
    return false
  }
}

/** Refuses a status from the asked chat while the recipient's ask still waits. */
export async function assertNoWaitingAsk(
  db: OrchestrationDb,
  store: Pick<BotItemsRemote, 'getStatus'>,
  asker: { id: string; name: string; sessionId: string | null },
  askedBotId: string,
  sessionId: string,
  /** The item `--item` names: a status about another item than the ask's doesn't answer it. */
  namedItem: BotItemRecord | null
): Promise<void> {
  const closedItems = new Set<string>()
  const asks = asker.sessionId
    ? siblingAsks(db, asker.id, asker.sessionId, sessionId)
    : recentAsks(db, asker.id, askedBotId, sessionId)
  for (const ask of asks) {
    const fromWorker = askFromWorker(ask)
    const answered = () => db.botRequestOutcomes.getBotRequestOutcome(ask.id) === 'answered'
    if (fromWorker && answered()) {
      continue
    }
    const uid = askItemUid(ask)
    if (uid) {
      if (closedItems.has(uid) || (namedItem && namedItem.uid !== uid)) {
        continue
      }
      // A deleted item is as closed as a done one.
      const status = await store.getStatus(uid)
      if (status === null || !isOpenBotItemStatus(status)) {
        closedItems.add(uid)
        continue
      }
    }
    const answeredQuestion = !uid && !fromWorker && ask.purpose === 'question' && answered()
    if (answeredQuestion && namedItem) {
      continue
    }
    // `--item` mail never reaches a side chat of the sender's own bot; an item comment always works.
    const other = asker.sessionId
      ? "goes on its item: `orca bot item comment <n> --text '...'`"
      : `can be sent with \`--to bot:${quotePosixDoubleQuotedUnlessPlain(asker.name)} --item <n>\``
    const hint = answeredQuestion ? ` A status about something else ${other}.` : ''
    throw new OrchestrationError(
      'bot_ask_waiting',
      `${asker.name} is waiting on your answer to its ${ask.purpose} ${ask.id}, so nothing was sent. If this answers ${asker.name}, reply with \`orca orchestration reply --id ${ask.id} --body '...'\`. If it asks ${asker.name} to do something, send it as a handoff (\`--type handoff\`). If it's only FYI, there's nothing to send.${hint}`
    )
  }
}
