// Where a connector conversation for a bot runs: a native chat in the bot's home, while the bot takes conversations.
import type { Bot } from '../../../shared/bot-types'
import {
  CONNECTOR_MAX_WORK_LINKS,
  ConnectorWorkLink
} from '../../../shared/connector-work-link-contract'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { ConversationBots } from '../../external-conversations/external-conversation-bots'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotChats, startBotSession } from './bot-chat-session'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { handleBotItemAskPress, runtimeBotItemAskPress } from '../items/bot-item-ask-press'
import type { BotController } from '../core/bot-controller'
import type { BotWorkRecord } from '../work/bot-work-record'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botSessionAgent } from '../turns/bot-preamble'
import { connectorOpenerActsFor } from '../access/bot-stamped-askers'
import {
  botGitHubRepoRuledOut,
  botTakesGitHubRepo,
  gitHubThreadRepo
} from '../../../shared/bots/connectors/bot-github-repos'

export function botConversations(deps: {
  bots: Pick<BotController, 'enabled' | 'list'>
  /** The bot's Chat, created on first use. */
  ensureChat: (botId: string) => Promise<string>
  /** A new native chat in the bot's home, acting for whom it is opened for. */
  startSession: (bot: Bot, actsFor: BotRequestAsker[]) => Promise<string>
  /** Live provider of an existing session; absent falls back to `bot.agent`. */
  sessionProvider?: (sessionId: string) => string | undefined
  botWork: Pick<BotWorkRecord, 'pullRequests'>
  launchOptions: (bot: Bot) => Record<string, string>
  pressItemAsk?: ConversationBots['pressItemAsk']
}): ConversationBots {
  const find = (botId: string) => deps.bots.list().find((entry) => entry.id === botId)
  return {
    refusal: (botId, where) => {
      // Bots off: the hello lists none, and a message already in flight finds none either.
      const bot = deps.bots.enabled() ? find(botId) : undefined
      if (!bot) {
        return 'bot_not_found'
      }
      if (bot.paused) {
        return 'bot_paused'
      }
      if (where?.key.source !== 'github') {
        return null
      }
      const repo = gitHubThreadRepo(where.key.externalId, where.asker)
      const refused = where.admitted
        ? botGitHubRepoRuledOut(bot, repo)
        : !botTakesGitHubRepo(bot, repo)
      return refused ? 'github_repo_not_chosen' : null
    },
    open: async ({ kind, botId }, opener) => {
      const bot = find(botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const sessionId =
        kind === 'bot-chat'
          ? await deps.ensureChat(botId)
          : await deps.startSession(bot, connectorOpenerActsFor(opener))
      const agent = botSessionAgent(bot.agent, deps.sessionProvider?.(sessionId))
      return { worktreeId: folderWorkspaceKey(bot.folderWorkspaceId), sessionId, agent }
    },
    workLinks: async ({ bot, source, externalId }) =>
      bot
        ? (
            await deps.botWork.pullRequests(
              bot.botId,
              { source, externalId },
              CONNECTOR_MAX_WORK_LINKS
            )
          ).flatMap((pr) => {
            // One link the cloud couldn't read is left out alone.
            const link = ConnectorWorkLink.safeParse({
              url: pr.url,
              title: `Pull request #${pr.number}`
            })
            return link.success ? [link.data] : []
          })
        : [],
    targetSelection: (botId) => {
      const bot = find(botId)
      const options = bot && deps.launchOptions(bot)
      return bot
        ? { agent: bot.agent, ...(options && Object.keys(options).length > 0 ? { options } : {}) }
        : null
    },
    ...(deps.pressItemAsk ? { pressItemAsk: deps.pressItemAsk } : {})
  }
}

export function runtimeBotConversations(runtime: OrcaRuntimeService): ConversationBots {
  const chats = runtimeBotChats(runtime)
  return botConversations({
    bots: runtime.bots,
    ensureChat: (botId) => chats.ensure(botId, 'owner'),
    // Stamped as it is made, so whose its work is never waits on its first message being read.
    startSession: (bot, actsFor) =>
      startBotSession(runtime, bot, { background: true, actsFor: { actsFor } }),
    sessionProvider: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.provider,
    botWork: runtime.botWork,
    launchOptions: (bot) => botEffectiveLaunchOptions(runtime.requireStore().getSettings(), bot),
    pressItemAsk: (input) => handleBotItemAskPress(runtimeBotItemAskPress(runtime), input)
  })
}
