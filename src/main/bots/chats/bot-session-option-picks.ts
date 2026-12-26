// A model or option picked in one of a bot's own conversations belongs to that bot, not to the owner's chats.
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchWithPicks } from '../../../shared/bots/chats/bot-launch'
import { botHasModelRelayChain } from '../../../shared/bots/bot-model-relay-match'
import type { NativeChatSessionOptionSettingsMutation } from '../../../shared/native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotController } from '../core/bot-controller'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { getBotModelRelayController } from '../bot-model-relay-registry'
import { botOfSession } from './bot-session-tabs'

/**
 * Keeps picks made in a bot's conversation from becoming the owner's default for every new chat.
 * Only the owner's Home Chat sets the bot's own model and options; a pick in any other chat stays
 * there. True when the picks belonged to a bot, whether or not its launch changed; false leaves
 * them to the owner's chat defaults.
 */
export async function keepSessionPicksOnBot(
  bots: Pick<BotController, 'enabled' | 'list' | 'update'>,
  mutation: NativeChatSessionOptionSettingsMutation,
  host: StructuredAgentSessionHost | null = getStructuredAgentSessionHost(),
  relayActiveSlot?: (botId: string) => 1 | 2 | 3
): Promise<boolean> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId || !bots.enabled()) {
    return false
  }
  const bot = botOfSession(bots, mutation.sessionId, host)
  if (!bot) {
    return false
  }
  // A conversation in the bot's home on another agent still is not the owner's chat to remember.
  if (bot.agent !== mutation.agent) {
    return true
  }
  if (!host || botHomeOfSession(bot, mutation.sessionId, botHomeRootOf(host)) !== 'owner') {
    return true
  }
  // When a relay chain is configured or a backup slot is active, chat picks never rewrite Model 1.
  const activeSlot =
    relayActiveSlot?.(bot.id) ?? getBotModelRelayController()?.readState(bot.id).activeSlot ?? 1
  if (activeSlot !== 1 || botHasModelRelayChain(bot, activeSlot)) {
    return true
  }
  if (sameLaunch(botLaunchWithPicks(bot.agent, bot.launch, mutation.picks), bot.launch)) {
    return true
  }
  await bots
    .update(bot.id, (current) =>
      current.agent === mutation.agent
        ? { launch: botLaunchWithPicks(current.agent, current.launch, mutation.picks) ?? null }
        : {}
    )
    .catch((error: unknown) => {
      console.warn("[bots] could not keep a chat's model pick on its bot", error)
    })
  return true
}

function sameLaunch(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}
