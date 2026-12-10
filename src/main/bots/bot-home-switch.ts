import type { Bot } from '../../shared/bot-types'
import { botHomeAgent, botHomes, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { newChatPermissionMode } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import type { BotHomeSwitch } from '../native-chat/agent-session-wire/host/structured-agent-session-bot-home-switch'
import type { BotController } from './bot-controller'

/** Moves a bot's Home Chats to the bot's agent: every message into one carries the switch while the chat
 *  runs another agent, unless the person picked that agent in the chat after the bot last took it. */
export function botHomeSwitch(
  deps: {
    bots: () => readonly Bot[]
    setHome: BotController['setHome']
  },
  warn: (message: string, error: unknown) => void = console.warn
): BotHomeSwitch {
  const homeOf = (sessionId: string): { bot: Bot; of: BotHomeOf } | null => {
    for (const bot of deps.bots()) {
      const home = botHomes(bot).find((entry) => entry.sessionId === sessionId)
      if (home) {
        return { bot, of: home.of }
      }
    }
    return null
  }
  return {
    target: (sessionId, provider) => {
      const home = homeOf(sessionId)
      if (
        !home ||
        provider === home.bot.agent ||
        botHomeAgent(home.bot, home.of) === home.bot.agent
      ) {
        return null
      }
      const { agent, launch, permissionMode } = home.bot
      const options = botLaunchSeedOptions(launch)
      const permission = permissionMode && newChatPermissionMode(agent, permissionMode)
      return {
        agent,
        ...(options ? { options } : {}),
        ...(permission ? { permissionMode: permission } : {})
      }
    },
    // Recorded once the chat runs the agent, so a switch that never lands stays owed.
    switched: (sessionId, provider) => {
      const home = homeOf(sessionId)
      if (home && provider === home.bot.agent) {
        void deps
          .setHome(home.bot.id, home.of, { sessionId, agent: provider })
          .catch((error: unknown) => warn('[bots] a switched Home Chat was not recorded:', error))
      }
    }
  }
}
