// One rail tick per message the owner posted in a group room, from the loaded shared timeline.

import { nativeChatUserMessagePreview } from '../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatRailItem } from '../native-chat/viewport/rail/native-chat-message-rail-items'

type TimelineMessage = BotGroupMessage & { detached?: true }

/** The owner's posts, including ones without an @mention, oldest first. `slotIndex` is the
 *  post's row in the room timeline, so a tick maps straight to its virtualized row. */
export function buildBotGroupRailItems(
  messages: readonly TimelineMessage[],
  ownerRows: ReadonlyMap<string, NativeChatMessage>,
  previous: readonly NativeChatRailItem[] = []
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
    const prior = previous[items.length]
    const same =
      prior?.id === message.id &&
      prior.slotIndex === index &&
      prior.text === preview.text &&
      prior.hasImages === hasImages &&
      prior.timestamp === message.createdAt
    items.push(
      same
        ? prior
        : {
            id: message.id,
            slotIndex: index,
            text: preview.text,
            hasImages,
            timestamp: message.createdAt
          }
    )
  })
  return items.length === previous.length && items.every((item, index) => item === previous[index])
    ? previous
    : items
}

/** The reply preview under a hovered tick: the bots' finished replies to that post, in order. */
export function botGroupRailReplyPreview(messages: readonly TimelineMessage[], id: string): string {
  const message = messages.find((candidate) => candidate.id === id)
  if (!message) {
    return ''
  }
  return message.turns
    .map((turn) => (typeof turn.reply === 'string' ? turn.reply : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
