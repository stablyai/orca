// Where a connector conversation for a bot runs: a native chat in the bot's home, while the bot takes conversations.
import type { Bot } from '#shared/bot-types'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { CONNECTOR_MAX_WORK_LINKS, ConnectorWorkLink } from '#shared/connector-work-link-contract'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type {
  ClosedTabReopenHandle,
  ConversationBots
} from '../../external-conversations/external-conversation-bots'
import {
  findLink,
  type ExternalConversationLinkStore
} from '../../external-conversations/external-conversation-links'
import type { ConversationKey } from '../../external-conversations/external-conversation-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { runtimeBotChats, startBotSession } from './bot-chat-session'
import { showBotSessionTab } from './bot-session-tab-show'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { handleBotItemAskPress, runtimeBotItemAskPress } from '../items/bot-item-ask-press'
import type { BotController } from '../core/bot-controller'
import type { BotWorkRecord } from '../work/bot-work-record'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { holdAgentSessionPublicationFence } from '../../runtime/agent-session/agent-session-publication-fence'
import { chatPersonOf } from '../team-share/chat-tab-person'
import { botSessionAgent } from '../turns/bot-preamble'
import { connectorOpenerActsFor } from '../access/bot-stamped-askers'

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
  prepareClosedTabReopen?: ConversationBots['prepareClosedTabReopen']
  pressItemAsk?: ConversationBots['pressItemAsk']
}): ConversationBots {
  const find = (botId: string) => deps.bots.list().find((entry) => entry.id === botId)
  return {
    refusal: (botId) => {
      // Bots off: the hello lists none, and a message already in flight finds none either.
      const bot = deps.bots.enabled() ? find(botId) : undefined
      return !bot ? 'bot_not_found' : bot.paused ? 'bot_paused' : null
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
    ...(deps.prepareClosedTabReopen ? { prepareClosedTabReopen: deps.prepareClosedTabReopen } : {}),
    ...(deps.pressItemAsk ? { pressItemAsk: deps.pressItemAsk } : {})
  }
}

function isLinkStore(value: unknown): value is ExternalConversationLinkStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    (('getAllWorktreeMeta' in value && typeof value.getAllWorktreeMeta === 'function') ||
      ('getFolderWorkspaces' in value && typeof value.getFolderWorkspaces === 'function'))
  )
}

function readLinkStore(runtime: OrcaRuntimeService): ExternalConversationLinkStore | null {
  try {
    const store: unknown = runtime.requireStore()
    return isLinkStore(store) ? store : null
  } catch {
    return null
  }
}

function prepareClosedBotTabReopen(
  runtime: OrcaRuntimeService,
  { key, botId, sessionId }: { key: ConversationKey; botId: string; sessionId: string }
): ClosedTabReopenHandle | null {
  try {
    const chats = runtime.parts?.chats
    if (!chats || typeof runtime.getExistingOrchestrationDb !== 'function') {
      return null
    }
    const host = getStructuredAgentSessionHost()
    const store = host?.deps.store
    // Check cheap in-memory closure state first so visible and background threads skip SQL reads.
    if (!host || !store || store.readOnly || !store.isSessionExplicitlyClosed(sessionId)) {
      return null
    }
    const eligibleOwnerBot = (requireExplicitlyClosed: boolean): Bot | null => {
      if (requireExplicitlyClosed && !store.isSessionExplicitlyClosed(sessionId)) {
        return null
      }
      const bots = runtime.bots.list()
      const bot = bots.find((entry) => entry.id === botId)
      const conv = store.getConversation(sessionId)
      if (!bot || !conv || !botOfHomeWorkspace([bot], conv.location.workspaceId)) {
        return null
      }
      const recordReader = readAgentSessionRecordStore()
      const resolveRoot = createChatOrcaSessionIdResolver(recordReader)
      const rootId = resolveRoot(sessionId)
      if (
        botHomeOfSession(bot, rootId, resolveRoot) !== null ||
        isBotGroupMemberSession(sessionId) ||
        isBotGroupMemberSession(rootId)
      ) {
        return null
      }
      const linkStore = readLinkStore(runtime)
      const linked = linkStore ? findLink(linkStore, key) : null
      if (
        !linked ||
        linked.workspace.sshHostId !== null ||
        linked.workspace.worktreeId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
        linked.link.bot?.kind !== 'bot' ||
        linked.link.bot.botId !== bot.id ||
        linked.link.sessionId !== sessionId
      ) {
        return null
      }
      const { starter, tab } = chatPersonOf(runtime, bots, sessionId)
      if (starter !== 'owner' || tab !== 'owner') {
        return null
      }
      if (chats.chatTabPeople(sessionId).some((person) => person !== 'owner')) {
        return null
      }
      return bot
    }
    if (!eligibleOwnerBot(true)) {
      return null
    }
    const initialReopenedAt = store.getRecord(sessionId)?.reopenedAt
    let openCount = 0
    let reclosedAfterOpen = false
    let movedToBackground = false
    let wasVisible = false
    const stopWatching = store.onRecordsChanged?.((_ids, tabsChanged) => {
      if (!tabsChanged) {
        return
      }
      if (store.isSessionInBackground(sessionId)) {
        movedToBackground = true
      }
      const visible = store.isSessionTabVisible(sessionId)
      if (visible && !wasVisible) {
        openCount += 1
      } else if (!visible && wasVisible) {
        reclosedAfterOpen = true
      }
      wasVisible = visible
    })
    let disposed = false
    const dispose = (): void => {
      if (!disposed) {
        disposed = true
        try {
          stopWatching?.()
        } catch (error) {
          console.warn('[connectors] releasing closed bot tab observer failed', {
            sessionId,
            botId,
            error
          })
        }
      }
    }
    return {
      dispose,
      reopen: async () => {
        let committed = false
        // Hold a revocable fence before eligibility checks so link/bot mutations abort the writer effect too.
        const heldFence = holdAgentSessionPublicationFence([
          JSON.stringify(['conversation', key.source, key.externalId]),
          JSON.stringify(['bot', botId])
        ])
        const stillEligible = (requireStillClosed: boolean): Bot | null => {
          if (
            movedToBackground ||
            reclosedAfterOpen ||
            Atomics.load(heldFence.fence, 0) === 0 ||
            getStructuredAgentSessionHost() !== host ||
            store.readOnly
          ) {
            return null
          }
          if (requireStillClosed) {
            if (openCount !== 0 || store.getRecord(sessionId)?.reopenedAt !== initialReopenedAt) {
              return null
            }
          } else if (openCount > 1 || !store.isSessionTabVisible(sessionId)) {
            return null
          }
          return eligibleOwnerBot(requireStillClosed)
        }
        try {
          const liveBot = stillEligible(true)
          if (!liveBot) {
            return
          }
          const check = (): void => {
            if (!stillEligible(!committed)) {
              throw new Error('Closed bot chat tab reopen was superseded')
            }
          }
          await showBotSessionTab(chats, liveBot, sessionId, {
            activate: false,
            workspaceAuthority: {
              writerFence: heldFence.fence,
              check,
              current: () => stillEligible(!committed) !== null,
              committed: () => {
                committed = true
              },
              saving: () => {}
            }
          })
        } catch (error) {
          console.warn(
            '[connectors] could not reopen closed bot chat tab after accepted delivery; use `orca bot chats open` to restore it',
            { sessionId, botId, error }
          )
        } finally {
          heldFence.release()
          dispose()
        }
      }
    }
  } catch (error) {
    console.warn('[connectors] could not inspect closed bot chat tab before delivery', {
      sessionId,
      botId,
      error
    })
    return null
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
    prepareClosedTabReopen: (input) => prepareClosedBotTabReopen(runtime, input),
    pressItemAsk: (input) => handleBotItemAskPress(runtimeBotItemAskPress(runtime), input)
  })
}
