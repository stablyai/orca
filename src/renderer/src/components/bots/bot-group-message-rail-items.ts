// One rail tick per message the owner posted in a group room, from the loaded shared timeline.

import { nativeChatUserMessagePreview } from '../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { BotGroupMessage, BotGroupPostedReply } from '../../../../shared/bots/bot-group-schema'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatRailItem } from '../native-chat/viewport/rail/native-chat-message-rail-items'

type TimelineMessage = BotGroupMessage & { detached?: true }

/** The owner's posts, including ones without an @mention, oldest first. `slotIndex` is the
 *  post's row in the room timeline, so a tick maps straight to its virtualized row. */
export function buildBotGroupRailItems(
  messages: readonly TimelineMessage[],
  ownerRows: ReadonlyMap<string, NativeChatMessage>
): readonly NativeChatRailItem[] {
  const items: NativeChatRailItem[] = []
  messages.forEach((message, index) => {
    const row = message.detached ? undefined : ownerRows.get(message.id)
    if (!row || message.author.kind !== 'owner') {
      return
    }
    const run = message.automationRun
    // A run's tick names its automation, never the prompt as if the owner wrote it.
    const preview = run
      ? { text: run.automation.name, imageCount: 0 }
      : nativeChatUserMessagePreview(row)
    const hasImages = preview.imageCount > 0
    items.push({
      id: message.id,
      slotIndex: index,
      text: preview.text,
      hasImages,
      timestamp: message.createdAt
    })
  })
  return items
}

/** The reply preview under a hovered tick: the bots' finished replies to that post, in order.
 *  The timeline moves placed replies out of their parent post into detached rows, so the replies
 *  come from the loaded posts as read (loaded) and the posted replies, matched by turn. */
export function botGroupRailReplyPreview(
  messages: readonly TimelineMessage[],
  id: string,
  loaded: readonly BotGroupMessage[] = messages,
  replies: readonly BotGroupPostedReply[] = []
): string {
  const message = loaded.find((candidate) => candidate.id === id)
  if (!message) {
    return ''
  }
  const posted = new Map(replies.map((reply) => [reply.turn.operationId, reply.turn.reply]))
  return message.turns
    .map((turn) => {
      const reply = posted.has(turn.operationId) ? posted.get(turn.operationId) : turn.reply
      return typeof reply === 'string' ? reply : ''
    })
    .concat(
      // Answers from bots on other computers are stored on the post's remote asks.
      (message.remoteAsks ?? []).map((ask) =>
        ask.reply?.kind === 'answer' ? ask.reply.text : ''
      )
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
