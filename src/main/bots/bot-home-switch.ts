// The one place a bot's Home Chat is owed its bot's new agent: the chat's next new turn switches in place.
import { newChatPermissionMode } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../shared/bot-types'
import {
  botHomeAgent,
  botHomeOwedAgent,
  botHomes,
  type BotHomeOf
} from '../../shared/bots/bot-home-of'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import type { StructuredAgentSessionOwedSwitch } from '../native-chat/agent-session-wire/host/structured-agent-session-owed-switch'
import type { BotController } from './bot-controller'

export function botHomeSwitch(deps: {
  bots: () => readonly Bot[]
  setHome: BotController['setHome']
  installed?: StructuredAgentSessionOwedSwitch['installed']
}): StructuredAgentSessionOwedSwitch {
  const homeOf = (sessionId: string): { bot: Bot; of: BotHomeOf } | null => {
    for (const bot of deps.bots()) {
      const home = bot.shareViewer ? null : botHomes(bot).find((h) => h.sessionId === sessionId)
      if (home) {
        return { bot, of: home.of }
      }
    }
    return null
  }
  // The Home has taken the bot's current agent, by this switch, a pick in it, or already running it.
  const record = ({ bot, of }: { bot: Bot; of: BotHomeOf }, sessionId: string): void => {
    if (botHomeAgent(bot, of) !== bot.agent) {
      deps
        .setHome(bot.id, of, { sessionId, agent: bot.agent })
        .catch((error: unknown) =>
          console.warn('[bots] a Home Chat agent was not recorded:', error)
        )
    }
  }
  return {
    target: (sessionId, current) => {
      const home = homeOf(sessionId)
      if (!home) {
        return null
      }
      const switchedInChat = current.providerSwitchedAtFence !== undefined
      const agent = botHomeOwedAgent(home.bot, home.of, current.provider, switchedInChat)
      if (!agent) {
        record(home, sessionId)
        return null
      }
      const options = botLaunchSeedOptions(home.bot.launch)
      const mode = home.bot.permissionMode && newChatPermissionMode(agent, home.bot.permissionMode)
      return { agent, ...(options ? { options } : {}), ...(mode ? { permissionMode: mode } : {}) }
    },
    ...(deps.installed ? { installed: deps.installed } : {}),
    // Picking the agent the Home runs keeps it there: the bot's agent counts as taken.
    named: (sessionId, picked) => {
      const home = homeOf(sessionId)
      if (home && picked) {
        record(home, sessionId)
      }
      return home !== null
    },
    switched: (sessionId) => {
      const home = homeOf(sessionId)
      if (home) {
        record(home, sessionId)
      }
    }
  }
}
