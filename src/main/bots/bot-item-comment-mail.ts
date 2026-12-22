// Which chat the owner's newest comment on an item went to, and whether its agent has it: read from the
// mail and the chat's own published work, never guessed.
import { botItemsChangeScope, type BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotItemEvent } from '../../shared/bots/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/bot-item-note-runs'
import {
  botItemUnansweredComment,
  type BotItemCommentMail
} from '../../shared/bots/bot-item-comment-wait'
import { parseBotItemMailOwner, parseBotItemMailUids } from '../../shared/bots/bot-item-owner'
import { structuredAgentSessionStatusStartedAt } from '../../shared/agent-session/view/structured-agent-session-status-started-at'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { listenForQuestionEdges } from '../runtime/orchestration/db/messages/question-edges'

const CHAT = 'orca_session_id:'

/** `recent`: the item's newest events, oldest first. */
export function botItemCommentMail(
  recent: readonly BotItemEvent[],
  db: OrchestrationDb | null,
  host: Pick<StructuredAgentSessionHost, 'publishedWork'> | null
): BotItemCommentMail | undefined {
  const comment = botItemUnansweredComment(recent)
  const eventId = comment?.id
  const mail = eventId ? db?.getMessageById(`${BOT_ITEM_MAIL_ID_PREFIX}${eventId}`) : undefined
  if (!comment || !eventId || !mail?.to_handle.startsWith(CHAT)) {
    return undefined
  }
  const sessionId = mail.to_handle.slice(CHAT.length)
  if (!mail.read) {
    return { eventId, sessionId }
  }
  const turn = host?.publishedWork(sessionId)?.activeTurn?.item
  const turnAt = turn && structuredAgentSessionStatusStartedAt('working', [turn], [], null, null)
  // Sent during the running reply and read: it joined it. One it opened, the chat's status names.
  return {
    eventId,
    sessionId,
    read: true,
    ...(turnAt !== undefined && comment.at >= turnAt ? { turnAt } : {})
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
      const payload = db()?.getMessageById(id)?.payload
      const ownerBotId = parseBotItemMailOwner(payload)?.botId
      return ownerBotId ? parseBotItemMailUids(payload).map((uid) => ({ uid, ownerBotId })) : []
    })
    const scope = botItemsChangeScope(items)
    if (scope) {
      notify(scope)
    }
  })
}
