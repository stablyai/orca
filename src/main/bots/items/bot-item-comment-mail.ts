// Which chat the owner's newest comment on an item went to, and whether its agent took it in: read from
// the mail, never guessed.
import { botItemsChangeScope, type BotChangeScope } from '#shared/bots/core/bot-change-scope'
import type { BotItemEvent } from '#shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import {
  botItemUnansweredComment,
  type BotItemCommentMail
} from '#shared/bots/items/bot-item-comment-wait'
import { parseBotItemMailOwner, parseBotItemMailUids } from '#shared/bots/items/bot-item-owner'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listenForQuestionEdges } from '../../runtime/orchestration/db/messages/question-edges'
import {
  orchestrationReader,
  type OrchestrationReaderClient
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { OWNER_DETAIL_DEADLINE_MS } from './bot-items-link-join-deadline'

const CHAT = 'orca_session_id:'

function commentMailFromRow(
  eventId: string,
  row: { to_handle: string; read: number } | null | undefined
): BotItemCommentMail | undefined {
  if (!row?.to_handle.startsWith(CHAT)) {
    return undefined
  }
  const sessionId = row.to_handle.slice(CHAT.length)
  return { eventId, sessionId, ...(row.read ? { read: true as const } : {}) }
}

/** `recent`: the item's newest events, oldest first. Runs off-thread and fails open past `deadlineMs`. */
export async function readBotItemCommentMail(
  recent: readonly BotItemEvent[],
  resolveDb: (() => string | OrchestrationDb | null) | undefined,
  deadlineMs = OWNER_DETAIL_DEADLINE_MS,
  reader?: Pick<OrchestrationReaderClient, 'readFile'>
): Promise<BotItemCommentMail | undefined> {
  const comment = botItemUnansweredComment(recent)
  const eventId = comment?.id
  if (!comment || !eventId || !resolveDb || deadlineMs <= 0) {
    return undefined
  }
  const messageId = `${BOT_ITEM_MAIL_ID_PREFIX}${eventId}`
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const db = resolveDb()
    if (!db) {
      return undefined
    }
    const lookup =
      typeof db === 'string'
        ? (reader ?? orchestrationReader()).readFile(
            db,
            'botItemCommentMail',
            { messageId },
            abort.signal
          )
        : orchestrationReader().read(db, 'botItemCommentMail', { messageId }, abort.signal)
    const settled = await new Promise<
      { ok: true; row: { to_handle: string; read: number } | null } | { ok: false }
    >((resolve) => {
      timer = setTimeout(() => {
        abort.abort()
        resolve({ ok: false })
      }, deadlineMs)
      timer.unref?.()
      lookup.then(
        (row) => resolve({ ok: true, row }),
        () => resolve({ ok: false })
      )
    })
    return settled.ok ? commentMailFromRow(eventId, settled.row) : undefined
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/** Tells the items' open views when a chat got their mail, and when it took it in. */
export function onBotItemMail(
  db: () => OrchestrationDb | null,
  notify: (scope: BotChangeScope) => void
): () => void {
  return listenForQuestionEdges((edge) => {
    const mails =
      edge.kind === 'mail' ? edge.ids.filter((id) => id.startsWith(BOT_ITEM_MAIL_ID_PREFIX)) : []
    const items = mails.flatMap((id) => {
      const payload = db()?.inbox.getMessageById(id)?.payload
      const ownerBotId = parseBotItemMailOwner(payload)?.botId
      return ownerBotId ? parseBotItemMailUids(payload).map((uid) => ({ uid, ownerBotId })) : []
    })
    const scope = botItemsChangeScope(items)
    if (scope) {
      notify(scope)
    }
  })
}
