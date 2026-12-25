import { randomUUID } from 'node:crypto'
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
import { readSharedBotActivity } from '../../../bots/bot-activity-host'
import { runtimeBotChats, startBotSession, botOnAgent } from '../../../bots/bot-chat-session'
import { resolveBotChatParentForNewChat } from '../../../bots/bot-chat-parent'
import { showBotSessionTab } from '../../../bots/bot-session-tab-show'
import { readPairedBotRosters, withPairedBotRosters } from '../../../bots/hosts/paired-bot-rosters'
import { connectedClientRosters } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { clientAskCallerBotId } from '../../orchestration/federation/client-asks/client-ask-root-session'
import { botOfSession } from '../../../bots/bot-session-tabs'
import {
  openEmptyBotChat,
  runtimeBotChatTreeHost
} from '../../../bots/chat-tree/bot-chat-tree-host'
import { BOT_LIST_METHOD } from './bots-list'
import { BOT_CREATE_METHOD } from './bots-create'
import { updateBot } from './bots-update'
import { BOT_AGENT_CHOICES_METHOD, hostOffersNewChatAgent } from './bots-agent-choices'
import { BOT_CHATS_METHODS, botChatsSummary, readBotChatsNow } from './bots-chats'
import { BOT_ASKS_METHOD } from './bots-asks'
import { BOT_CHAT_TREE_METHODS } from './bots-chat-tree'
import { BOT_MEMORY_METHODS } from './bots-memory'
import { BOT_KICKOFF_METHODS } from './bots-kickoff'
import { newHomeChatOf } from './bots-caller-home'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { namedOrCallerBot } from './bots-caller-bot'
import { ownerOnly } from './bots-caller-gates'
import { deleteBotHandler } from './bots-delete-cleanup'
import { defineMethod, InvalidArgumentError, type RpcContext, notShared } from '../core'
import { botSkillProjectViews } from '../../../bots/bot-skill-projects'
import { botOwnSkillsView } from '../../../bots/bot-own-skills'
import { botHomeFolder } from '../../../bots/bot-home'
import { OWNER_ACTS_FOR } from '../../../../shared/bots/access/bot-acts-for'
import { botShareScopeOf, emptyChatReusableBy } from '../../../bots/team-share/bot-share-chats'
import { startBotShareSession } from '../../../bots/team-share/bot-share-session-start'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'

/** New Home Chat: from Orca, a script, or the bot's own Home Chat, whatever started its turn. */
async function newHomeChat(params: BotChatResetParams, context: RpcContext) {
  const { runtime } = context
  runtime.bots.assertEnabled()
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
    params: BotRoster,
    handler: async (params, context) => {
      const { runtime } = context
      const share = botShareScopedView(context)
      if (share) {
        return { bots: share['bots.roster']() }
      }
      // A session id names a chat only on its own host, so a paired client's claim names none.
      const sid = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
      const caller = sid ? botOfSession(runtime.bots, sid) : null
      const records = params.withoutChats
        ? null
        : new Map(runtime.bots.list().map((bot) => [bot.id, bot]))
      // A paired client reads each server itself, so only a host's own callers fan out.
      const paired =
        params.allComputers && context.pairedDeviceId === undefined
          ? readPairedBotRosters(runtime).then((rosters) => {
              runtime.pairedBotRosters.remember(rosters, { complete: true })
              return rosters
            })
          : null
      const roster = await runtime.bots.roster()
      if (records && roster.some((entry) => records.has(entry.id))) {
        await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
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
        own.push(entry.id === caller?.id ? { ...entry, self: true as const } : entry)
      }
      const listed = paired ? withPairedBotRosters(own, await paired) : { bots: own }
      // Computers paired to this one, connected now, and the bots each lets this Orca's agents ask:
      // only for this host's own callers, so a paired computer reading it never lists itself.
      const id = paired ? clientAskCallerBotId(runtime, sid ?? params.callerTerminalHandle) : null
      const clients = paired ? connectedClientRosters(runtime, id) : []
      return clients.length > 0 ? { ...listed, clients } : listed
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
    params: BotUpdate,
    handler: updateBot
  }),
  defineMethod({
    name: 'bots.skillProjects.scan',
    ...notShared('workspace'),
    params: BotSkillProjectsScan,
    handler: async (params, { runtime }) => {
      const bot = params.botId
        ? runtime.bots.list().find((entry) => entry.id === params.botId)
        : undefined
      const [projects, own] = await Promise.all([
        botSkillProjectViews(params.repoIds, runtime.listRepos()),
        bot ? botOwnSkillsView(botHomeFolder(bot)) : undefined
      ])
      return own ? { projects, own } : { projects }
    }
  }),
  defineMethod({
    name: 'bots.avatar.upload',
    ...notShared('workspace'),
    params: BotAvatarUpload,
    handler: async (params, { runtime }) => ({
      bot: await runtime.bots.setAvatarImage(
        params.botId,
        Buffer.from(params.png, 'base64'),
        params.expectedAvatarRevision,
        params.expectedAvatarEpoch
      )
    })
  }),
  defineMethod({
    name: 'bots.avatar.read',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotAvatarRead,
    handler: async (params, { runtime }) => {
      if (params.catalogRevision !== undefined) {
        return runtime.bots.generationRevision(
          params.botId,
          params.catalogRevision,
          params.catalogEpoch
        )
      }
      const { png, avatar } = await runtime.bots.readAvatarUpload(params.botId)
      return { png: png ? png.toString('base64') : null, avatar }
    }
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.wanted',
    ...notShared('workspace'),
    params: BotSlackIconWanted,
    handler: (params, { runtime }) => runtime.bots.slackIcons.wanted(params.botId, params.look)
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.upload',
    ...notShared('workspace'),
    params: BotSlackIconUpload,
    handler: async (params, { runtime }) => ({
      stored: await runtime.bots.slackIcons.store(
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
    params: BotActivityRead,
    handler: async (params, context) => ({
      activity:
        (await botShareScopedView(context)?.['bots.activity']()) ??
        (await readSharedBotActivity(context.runtime, params.botId))
    })
  }),
  defineMethod({
    name: 'bots.delete',
    ...notShared('workspace'),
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
    params: BotChatReset,
    handler: newHomeChat
  }),
  defineMethod({
    // A new conversation beside the Chat, started the way the bot's thread sessions are.
    name: 'bots.session.start',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    params: BotSessionStart,
    handler: async (params, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const onAgent = botOnAgent(bot, params.agent)
      const share = botShareScopeOf(context)
      if (share) {
        if (params.parentChatId !== undefined) {
          throw new InvalidArgumentError('Nested sub-chats are not supported on shared bots.')
        }
        // A teammate picks from the agents the owner's + menu offers, and no other.
        if (
          onAgent.agent !== bot.agent &&
          !(await hostOffersNewChatAgent(runtime, onAgent.agent))
        ) {
          throw new Error('agent_not_offered')
        }
        return { sessionId: await startBotShareSession(runtime, onAgent, share, params.newChatId) }
      }
      // The owner's own chat, as Home Chat is: recorded so a /clear never leaves it unattributed.
      const actsFor = { actsFor: [...OWNER_ACTS_FOR] }
      const db = runtime.getOrchestrationDb()
      if (params.parentChatId !== undefined) {
        const parentChatId = await resolveBotChatParentForNewChat(
          runtime,
          bot,
          params.parentChatId,
          null
        )
        const sessionId = randomUUID()
        // Record the parent link before publishing the session so the first chatTree push already
        // renders this sub-chat under its parent with zero top-level flicker.
        db.botChatParents.setBotChatParent(bot.id, sessionId, parentChatId)
        try {
          await startBotSession(runtime, onAgent, { sessionId, actsFor })
        } catch (error) {
          db.botChatParents.setBotChatParent(bot.id, sessionId, null)
          throw error
        }
        await showBotSessionTab(runtime, onAgent, sessionId, { activate: true }).catch(
          (error: unknown) => console.error('[bots] new sub-chat tab was not activated:', error)
        )
        runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
        return { sessionId }
      }
      // Like a blank page: an empty top-level chat already open is the new chat, not one more.
      const isNestedChat = (chatId: string): boolean => {
        if (typeof db.botChatParents?.listBotChatParentsByChatIds === 'function') {
          return db.botChatParents.listBotChatParentsByChatIds([chatId]).has(chatId)
        }
        if (typeof db.botChatParents?.listBotChatParentsForBot === 'function') {
          return db.botChatParents.listBotChatParentsForBot(bot.id).has(chatId)
        }
        return false
      }
      const reusable = emptyChatReusableBy(runtime, null)
      const empty = await openEmptyBotChat(
        runtimeBotChatTreeHost(runtime),
        onAgent,
        (chatId) => !isNestedChat(chatId) && reusable(chatId)
      ).catch((error: unknown) => {
        console.error('[bots] failed to look for an empty chat to reuse:', error)
        return null
      })
      // Revalidate after async lookup in case another request nested the candidate mid-flight.
      if (empty === null || isNestedChat(empty)) {
        return { sessionId: await startBotSession(runtime, onAgent, { actsFor }) }
      }
      await showBotSessionTab(runtime, onAgent, empty).catch((error: unknown) =>
        console.error('[bots] reused chat tab was not opened:', error)
      )
      return { sessionId: empty }
    }
  })
]
