// Which chat the owner's newest comment on an item went to, and whether its agent took it in: read from
// the mail, never guessed.
import {
  botItemsChangeScope,
  type BotChangeScope
} from '../../../shared/bots/core/bot-change-scope'
import type { BotItemEvent } from '../../../shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../shared/bots/items/bot-item-note-runs'
import {
  botItemUnansweredComment,
  type BotItemCommentMail
} from '../../../shared/bots/items/bot-item-comment-wait'
import {
  parseBotItemMailOwner,
  parseBotItemMailUids
} from '../../../shared/bots/items/bot-item-owner'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listenForQuestionEdges } from '../../runtime/orchestration/db/messages/question-edges'

const CHAT = 'orca_session_id:'

/** `recent`: the item's newest events, oldest first. */
export function botItemCommentMail(
  recent: readonly BotItemEvent[],
  db: OrchestrationDb | null
): BotItemCommentMail | undefined {
  const comment = botItemUnansweredComment(recent)
  const eventId = comment?.id
  const mail = eventId
    ? db?.inbox.getMessageById(`${BOT_ITEM_MAIL_ID_PREFIX}${eventId}`)
    : undefined
  if (!comment || !eventId || !mail?.to_handle.startsWith(CHAT)) {
    return undefined
  }
  const sessionId = mail.to_handle.slice(CHAT.length)
  return { eventId, sessionId, ...(mail.read ? { read: true as const } : {}) }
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
