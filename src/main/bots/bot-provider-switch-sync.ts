// Syncs a bot's default agent and launch options when the owner's Home Chat switches harness.
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../shared/bots/bot-launch'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotController } from './bot-controller'
import { botHomeFolder } from './bot-home'
import { linkBotOwnSkills } from './bot-own-skills'

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome'>
  }
) {
  return async (
    record: AgentSessionRecord,
    _previousProvider?: string,
    typedBy?: AgentJournalMessageItem['typedBy']
  ): Promise<void> => {
    const bot = deps.botOfRecord(record)
    if (!bot || !isBotAgent(record.provider)) {
      return
    }
    if (
      typedBy &&
      typedBy.by !== 'host' &&
      (typedBy.own === false || (typedBy.own !== true && (bot.shares?.length ?? 0) > 0))
    ) {
      return
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    if (botHomeOfSession(bot, record.sessionId, rootOf) !== 'owner') {
      return
    }
    const parsedLaunch = botLaunchFromChoices({ options: record.options })
    const launch =
      parsedLaunch && BotLaunchSchema.safeParse(parsedLaunch).success ? parsedLaunch : null
    const updated = await deps.bots.setHome(
      bot.id,
      'owner',
      { sessionId: record.sessionId, agent: record.provider },
      { agent: record.provider, launch }
    )
    await linkBotOwnSkills(botHomeFolder(updated), { agent: record.provider }).catch(
      (error: unknown) => {
        console.warn("[bots] the bot's own skills could not be linked", updated.id, error)
      }
    )
  }
}
