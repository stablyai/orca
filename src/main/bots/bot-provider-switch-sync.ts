// Syncs a bot's default agent and launch options when any of the owner's bot chats switches harness.
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { actsForOwner } from '../../shared/bots/bot-acts-for'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botLaunchFromChoices, BotLaunchSchema } from '../../shared/bots/bot-launch'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotConversationActsFor } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { BotController } from './bot-controller'
import { botHomeFolder } from './bot-home'
import type { BotLookAroundStore } from './bot-look-around-store'
import { linkBotOwnSkills } from './bot-own-skills'
import { isTeammateTabList } from './team-share/teammate-rules'

export type BotProviderSwitchSyncOptions = {
  rootOfSession?: (sessionId: string) => string
  readConversationActsFor?: (
    rootSessionId: string
  ) => Pick<BotConversationActsFor, 'actsFor' | 'listHolder'> | undefined
}

export function createBotProviderSwitchSync(
  deps: BotProviderSwitchSyncOptions & {
    botOfRecord: (record: AgentSessionRecord) => Bot | null
    bots: Pick<BotController, 'setHome' | 'update'>
    lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'>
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
      (typedBy.own === false ||
        (typedBy.by === 'device' &&
          typedBy.accountId !== undefined &&
          bot.shares?.some(
            (share) => share.kind === 'account' && share.accountId === typedBy.accountId
          )))
    ) {
      return
    }
    if (
      deps.lookAround.botOfLook(record.sessionId) !== null ||
      deps.lookAround.botOfTidyUp(record.sessionId) !== null ||
      isBotGroupMemberSession(record.sessionId)
    ) {
      return
    }
    const rootOf = deps.rootOfSession ?? ((id: string) => id)
    const root = rootOf(record.sessionId)
    const homeOf = botHomeOfSession(bot, record.sessionId, rootOf)
    if (homeOf !== null && homeOf !== 'owner') {
      return
    }
    if (homeOf === null) {
      const isAnyShareHome = bot.shares?.some(
        (share) =>
          share.kind === 'account' &&
          share.homeSessionId !== undefined &&
          rootOf(share.homeSessionId) === root
      )
      if (isAnyShareHome) {
        return
      }
      const recorded = deps.readConversationActsFor?.(root)
      if (
        recorded &&
        (!actsForOwner(recorded.actsFor) ||
          (recorded.listHolder !== undefined && isTeammateTabList(recorded.listHolder)))
      ) {
        return
      }
    }
    const parsedLaunch = botLaunchFromChoices({ options: record.options })
    const launch =
      parsedLaunch && BotLaunchSchema.safeParse(parsedLaunch).success ? parsedLaunch : null
    const updated =
      homeOf === 'owner'
        ? await deps.bots.setHome(
            bot.id,
            'owner',
            { sessionId: record.sessionId, agent: record.provider },
            { agent: record.provider, launch }
          )
        : await deps.bots.update(bot.id, { agent: record.provider, launch })
    await linkBotOwnSkills(botHomeFolder(updated), { agent: record.provider }).catch(
      (error: unknown) => {
        console.warn("[bots] the bot's own skills could not be linked", updated.id, error)
      }
    )
  }
}
