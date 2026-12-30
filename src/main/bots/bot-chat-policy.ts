// A bot's own say over its chats: whether a finished one closes by itself, and when an idle one's
// agent stops. `orca bot chat-policy set` changes it, the bot's owner asks in chat.
import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { botChatAutoClose } from '../../shared/bots/bot-chat-lifecycle'

export type BotChatPolicyPatch = {
  autoClose?: Bot['chatAutoClose']
  /** Minutes, 0 for never, null to follow the host's setting again. */
  idleStopMinutes?: number | null
}

type PolicyBots = {
  update: (
    id: string,
    patch: (bot: Bot) => Pick<BotHostUpdates, 'chatAutoClose' | 'chatIdleStopMinutes'>
  ) => Promise<Bot>
}

/** What changed, in the words the chat line shows. */
export function chatPolicyChangeText(before: Bot, after: Bot): string {
  const parts: string[] = []
  if (botChatAutoClose(before) !== botChatAutoClose(after)) {
    parts.push(
      botChatAutoClose(after) === 'off'
        ? 'Auto-close turned off'
        : 'Auto-close on when an item is done'
    )
  }
  if (before.chatIdleStopMinutes !== after.chatIdleStopMinutes) {
    const minutes = after.chatIdleStopMinutes
    parts.push(
      minutes === undefined
        ? 'Idle shutdown follows the host setting'
        : minutes === 0
          ? 'Idle shutdown turned off'
          : `Idle shutdown after ${minutes} minutes`
    )
  }
  return parts.length > 0 ? parts.join('; ') : 'Chat policy unchanged'
}

/** Saves the named fields, read as saved inside the update queue so an edit elsewhere is not undone. */
export async function setBotChatPolicy(
  bots: PolicyBots,
  botId: string,
  patch: BotChatPolicyPatch
): Promise<{ bot: Bot; change: string }> {
  let before: Bot | null = null
  const bot = await bots.update(botId, (current) => {
    before = current
    return {
      ...(patch.autoClose !== undefined ? { chatAutoClose: patch.autoClose } : {}),
      ...(patch.idleStopMinutes !== undefined ? { chatIdleStopMinutes: patch.idleStopMinutes } : {})
    }
  })
  return { bot, change: chatPolicyChangeText(before ?? bot, bot) }
}
