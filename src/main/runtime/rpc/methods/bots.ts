import { isWorkerSession } from '../../../bots/chats/bot-session-instructions'
import { botActivityForClient } from '../automation-rules-for-client'
import { SHARE_BY_BOT, SHARE_SCOPED } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import type { BotRosterEntry } from '../../../../shared/bot-roster'
import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
import {
  BotActivityRead,
  BotAvatarRead,
  BotAvatarUpload,
  BotChatReset,
  BotDelete,
  BotRoster,
  BotSessionStart,
  BotSkillProjectsScan,
  BotUpdate,
  type BotChatResetParams
} from '../../../../shared/rpc-contract/bots-params'
import {
  BotSlackIconUpload,
  BotSlackIconWanted
} from '../../../../shared/rpc-contract/bot-avatar-params'
import { readSharedBotActivity } from '../../../bots/work/bot-activity-host'
import { runtimeBotChats, startBotSession, botOnAgent } from '../../../bots/chats/bot-chat-session'
import { showBotSessionTab } from '../../../bots/chats/bot-session-tab-show'
import {
  readPairedBotRosters,
  readPairedServerBots,
  withPairedBotRosters
} from '../../../bots/hosts/paired-bot-rosters'
import { PAIRED_SERVER_BOTS_METHOD } from '../../../../shared/bots/paired-server-bots'
import { connectedClientRosters } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { clientAskCallerBotId } from '../../orchestration/federation/client-asks/client-ask-root-session'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import {
  openEmptyBotChat,
  runtimeBotChatTreeHost
} from '../../../bots/chat-tree/bot-chat-tree-host'
import { BOT_LIST_METHOD } from './bots/roster/bots-list'
import { BOT_CREATE_METHOD } from './bots/roster/bots-create'
import { updateBot } from './bots-update'
import { BOT_CONNECTION_SET } from './bots/connectors/bots-connection'
import { BOT_AGENT_CHOICES_METHOD, hostOffersNewChatAgent } from './bots/roster/agent-choices'
import { botChatsSummary, readBotChatsNow } from './bots/chats/chat-list'
import { BOT_CHATS_METHODS } from './bots-chats'
import { BOT_ASKS_METHOD } from './bots/chats/bots-asks'
import { BOT_CHAT_TREE_METHODS } from './bots/chats/chat-tree'
import { BOT_MEMORY_METHODS } from './bots/soul-memory/bots-memory'
import { BOT_KICKOFF_METHODS } from './bots/chats/bots-kickoff'
import { newHomeChatOf } from './bots/chats/caller-home'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { namedOrCallerBot } from './bots/access/caller-bot'
import { ownerOnly } from './bots/access/caller-gates'
import { deleteBotHandler } from './bots/roster/delete-cleanup'
import { defineMethod, type RpcContext, notShared } from '../core'
import { botSkillProjectViews } from '../../../bots/skills/bot-skill-projects'
import { botOwnSkillsView } from '../../../bots/skills/bot-own-skills'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { OWNER_ACTS_FOR } from '../../../../shared/bots/access/bot-acts-for'
import { botShareScopeOf, emptyChatReusableBy } from '../../../bots/team-share/bot-share-chats'
import { startBotShareSession } from '../../../bots/team-share/bot-share-session-start'
import {
  botShareScopedView,
  changedBotAnswer
} from '../../../bots/team-share/bot-share-scoped-view'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** New Home Chat: from Orca, a script, or the bot's own Home Chat, whatever started its turn. */
async function newHomeChat(params: BotChatResetParams, context: RpcContext) {
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  const { bot, caller, callerBot } = namedOrCallerBot(params, context)
  const of = newHomeChatOf({
    scope: botShareScopeOf(context),
    bot,
    caller,
    callerBot,
    rootOf: createChatOrcaSessionIdResolver()
  })
  // Its old Home's queued messages move over; requests it never read are dropped.
  const sessionId = await runtimeBotChats(runtime).reset(bot.id, of, caller)
  return { sessionId }
}

// Off, nothing creates a bot or opens its Chat; listing, editing and deleting stay.
export const BOT_METHODS = [
  BOT_LIST_METHOD,
  defineMethod({
    name: 'bots.roster',
    permission: 'workspace',
    share: SHARE_SCOPED,
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: BotRoster,
    handler: async (params, context) => {
      const { runtime } = context
      const share = botShareScopedView(context)
      if (share) {
        return { bots: share['bots.roster']() }
      }
      // A session id names a chat only on its own host, so a paired client's claim names none.
      const sid = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
      const caller = sid ? botOfSession(runtime.parts.bots.records, sid) : null
      // A worker in the bot's home is not the bot: its owner's choices are not for it.
      const isChat =
        sid && !isWorkerSession(sid, () => runtime.parts.orchestration.getOrchestrationDb())
      const callerChoices =
        caller && isChat ? { choices: runtime.parts.bots.records.workChoices(caller) } : undefined
      const records = params.withoutChats
        ? null
        : new Map(runtime.parts.bots.records.list().map((bot) => [bot.id, bot]))
      // A paired client reads each server itself, so only a host's own callers fan out.
      const paired =
        params.allComputers && context.pairedDeviceId === undefined
          ? readPairedBotRosters(runtime.parts.orchestration).then((rosters) => {
              runtime.parts.bots.pairedBotRosters.remember(rosters, { complete: true })
              return rosters
            })
          : null
      const roster = await runtime.parts.bots.records.roster()
      if (records && roster.some((entry) => records.has(entry.id))) {
        await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
      }
      const own: BotRosterEntry[] = []
      for (const rosterEntry of roster) {
        const bot = records?.get(rosterEntry.id)
        let chats: BotRosterEntry['chats'] | null = null
        if (bot) {
          await yieldToEventLoop()
          // Unreadable chats leave the list printing, without that line.
          try {
            chats = botChatsSummary(readBotChatsNow(runtime, bot, caller ? (sid ?? null) : null))
          } catch {
            chats = null
          }
        }
        const entry = chats ? { ...rosterEntry, chats } : rosterEntry
        own.push(
          entry.id === caller?.id ? { ...entry, self: true as const, ...callerChoices } : entry
        )
      }
      const listed = paired ? withPairedBotRosters(own, await paired) : { bots: own }
      // Computers paired to this one, connected now, and the bots each lets this Orca's agents ask:
      // only for this host's own callers, so a paired computer reading it never lists itself.
      const id = paired ? clientAskCallerBotId(runtime, sid ?? params.callerTerminalHandle) : null
      const clients = paired ? connectedClientRosters(runtime, id) : []
      return clients.length > 0 ? { ...listed, clients } : listed
    }
  }),
  defineMethod({
    // A paired web window reaches only this host, so it reads this host's paired servers' bots here.
    name: PAIRED_SERVER_BOTS_METHOD,
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => {
      const { answer, rosters } = await readPairedServerBots(
        runtime.parts.orchestration,
        runtime.parts.host.getRuntimeId()
      )
      runtime.parts.bots.pairedBotRosters.remember(rosters, { complete: true })
      return answer
    }
  }),
  BOT_CREATE_METHOD,
  BOT_AGENT_CHOICES_METHOD,
  ...BOT_CHATS_METHODS,
  BOT_ASKS_METHOD,
  ...BOT_CHAT_TREE_METHODS,
  ...BOT_MEMORY_METHODS,
  defineMethod({
    name: 'bots.update',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotUpdate,
    handler: updateBot
  }),
  BOT_CONNECTION_SET,
  defineMethod({
    name: 'bots.skillProjects.scan',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotSkillProjectsScan,
    handler: async (params, { runtime }) => {
      const bot = params.botId
        ? runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
        : undefined
      const [projects, own] = await Promise.all([
        botSkillProjectViews(params.repoIds, runtime.parts.catalog.listRepos()),
        bot ? botOwnSkillsView(botHomeFolder(bot)) : undefined
      ])
      return own
        ? ({ projects, own } satisfies RpcResultByMethod['bots.skillProjects.scan'])
        : { projects }
    }
  }),
  defineMethod({
    name: 'bots.avatar.upload',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotAvatarUpload,
    handler: async (params, context) =>
      changedBotAnswer(
        context,
        await context.runtime.parts.bots.records.setAvatarImage(
          params.botId,
          Buffer.from(params.png, 'base64'),
          params.expectedAvatarRevision,
          params.expectedAvatarEpoch
        )
      )
  }),
  defineMethod({
    name: 'bots.avatar.read',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotAvatarRead,
    handler: async (params, { runtime }) => {
      if (params.catalogRevision !== undefined) {
        return runtime.parts.bots.records.generationRevision(
          params.botId,
          params.catalogRevision,
          params.catalogEpoch
        )
      }
      const { png, avatar } = await runtime.parts.bots.records.readAvatarUpload(params.botId)
      return {
        png: png ? png.toString('base64') : null,
        avatar
      } satisfies RpcResultByMethod['bots.avatar.read']
    }
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.wanted',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotSlackIconWanted,
    handler: (params, { runtime }) =>
      runtime.parts.bots.records.slackIcons.wanted(params.botId, params.look)
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.upload',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotSlackIconUpload,
    handler: async (params, { runtime }) => ({
      stored: await runtime.parts.bots.records.slackIcons.store(
        params.botId,
        params.look,
        Buffer.from(params.png, 'base64')
      )
    })
  }),
  defineMethod({
    name: 'bots.activity',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotActivityRead,
    handler: async (params, context) => ({
      activity: botActivityForClient(
        (await botShareScopedView(context)?.['bots.activity']()) ??
          (await readSharedBotActivity(context.runtime, params.botId)),
        context
      )
    })
  }),
  defineMethod({
    name: 'bots.delete',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotDelete,
    handler: (params, context) => {
      ownerOnly(context, 'Only your owner deletes a bot, in Orca.')
      return deleteBotHandler(params, context.runtime)
    }
  }),
  ...BOT_KICKOFF_METHODS,
  defineMethod({
    name: 'bots.chat.reset',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotChatReset,
    handler: newHomeChat
  }),
  defineMethod({
    // A new conversation beside the Chat, started the way the bot's thread sessions are.
    name: 'bots.session.start',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotSessionStart,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.parts.bots.records.assertEnabled()
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const onAgent = botOnAgent(bot, params.agent)
      const share = botShareScopeOf(context)
      if (share) {
        // A teammate picks from the agents the owner's + menu offers, and no other.
        if (
          onAgent.agent !== bot.agent &&
          !(await hostOffersNewChatAgent(runtime, onAgent.agent))
        ) {
          throw new Error('agent_not_offered')
        }
        return { sessionId: await startBotShareSession(runtime, onAgent, share, params.newChatId) }
      }
      // Like a blank page: an empty chat already open is the new chat, not one more.
      const empty = await openEmptyBotChat(
        runtimeBotChatTreeHost(runtime),
        onAgent,
        emptyChatReusableBy(runtime, null)
      ).catch((error: unknown) => {
        console.error('[bots] failed to look for an empty chat to reuse:', error)
        return null
      })
      // The owner's own chat, as Home Chat is: recorded so a /clear never leaves it unattributed.
      const actsFor = { actsFor: [...OWNER_ACTS_FOR] }
      if (empty === null) {
        return { sessionId: await startBotSession(runtime, onAgent, { actsFor }) }
      }
      await showBotSessionTab(runtime.parts.chats, onAgent, empty).catch((error: unknown) =>
        console.error('[bots] reused chat tab was not opened:', error)
      )
      return { sessionId: empty }
    }
  })
]
