// Whose Home a bot's Composio setup cards and turns land in: the person who last pressed one of its
// setup buttons (or the Home whose agent asked for it), kept across restarts. With none known, the
// setup posts nowhere rather than in someone else's chat.
import { botHome, botHomeOfSession, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import type { Bot } from '../../../../shared/bot-types'
import { callerBotHome } from '../../../bots/team-share/bot-share-chats'
import { composioSetupHomes } from '../../../composio/composio-setup-homes'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError, type RpcContext } from '../core'
import type { ComposioSetupChat } from '../../../composio/composio-setup'
import { runtimeBotChats } from '../../../bots/bot-chat-session'

export const COMPOSIO_SETUP_HOME_UNKNOWN =
  'Orca doesn’t know whose chat this Composio setup is in. Start it again from Connectors.'

/** The Home the bot's setup writes to; null until someone starts it. */
export function composioSetupHomeOf(botId: string): BotHomeOf | null {
  return composioSetupHomes().get(botId)
}

/** The chat that Home is, once opened; none when the Home isn't known. */
export function composioSetupChatOf(bot: Bot): string | undefined {
  const home = composioSetupHomeOf(bot.id)
  return (home && botHome(bot, home)) ?? undefined
}

/** The setup's chat deps: its turns and cards in that Home, and nowhere when it isn't known. */
export function composioSetupChatDeps(
  runtime: OrcaRuntimeService,
  botOf: (botId: string) => Bot
): Pick<ComposioSetupChat, 'tellBot' | 'chatOf'> {
  return {
    tellBot: async (botId, line) => {
      const home = composioSetupHomeOf(botId)
      if (!home) {
        throw new InvalidArgumentError(COMPOSIO_SETUP_HOME_UNKNOWN)
      }
      return runtimeBotChats(runtime).sendToChat(botId, home, line, 'card-answer')
    },
    chatOf: (botId) => composioSetupChatOf(botOf(botId))
  }
}

/** A person's setup button (`pressed`, as a sign-in started from a card is): what follows lands in
 *  their Home. An agent's call from a Home Chat lands in that Home; from any other chat it keeps the
 *  last one. */
export function noteComposioSetupHome(
  context: RpcContext,
  botId: string,
  pressed = true,
  callerSessionId?: string
): void {
  if (!pressed) {
    return
  }
  if (!isAgentRpcCaller(context.caller)) {
    composioSetupHomes().set(botId, callerBotHome(context))
    return
  }
  const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
  const home = bot && callerSessionId ? botHomeOfSession(bot, callerSessionId) : null
  if (home) {
    composioSetupHomes().set(botId, home)
  }
}
