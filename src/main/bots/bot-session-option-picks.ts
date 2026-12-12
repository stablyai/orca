// A model or option picked in one of a bot's own conversations belongs to that bot, not to the owner's chats.
import { botLaunchWithPicks } from '../../shared/bots/bot-launch'
import type { NativeChatSessionOptionSettingsMutation } from '../../shared/native-chat/input/native-chat-session-options'
import type { BotController } from './bot-controller'
import { botOfSession } from './bot-session-tabs'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

type SessionLookup = Parameters<typeof botOfSession>[2]

/**
 * Keeps picks made in a bot's conversation (its Chat, a look-around, an automation run) as that
 * bot's model and options, so they never become the owner's default for every new chat. True when
 * the picks belonged to a bot, whether or not its launch changed; false leaves them to the owner's
 * chat defaults.
 */
export async function keepSessionPicksOnBot(
  bots: Pick<BotController, 'enabled' | 'list' | 'update'>,
  mutation: NativeChatSessionOptionSettingsMutation,
  host: SessionLookup | null = getStructuredAgentSessionHost()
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
  const home = host?.deps?.store.getConversation(mutation.sessionId)?.accountHome
  const pinnedProfile =
    home && isLegacyAgentSessionAccountHome(home) ? home.hermesProfile : undefined
  // An older chat keeps its own models; it cannot save one as the new profile's default.
  if (
    bot.hermesProfile !== pinnedProfile ||
    sameLaunch(botLaunchWithPicks(bot.agent, bot.launch, mutation.picks), bot.launch)
  ) {
    return true
  }
  await bots
    .update(bot.id, (current) =>
      current.agent === mutation.agent && current.hermesProfile === pinnedProfile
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
