import { isWorkerSession } from '../../../bots/chats/bot-session-instructions'
import { botActivityForClient } from '../automation-rules-for-client'
import { SHARE_BY_BOT, SHARE_SCOPED } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import type { BotRosterEntry } from '../../../../shared/bot-roster'
import { yieldToEventLoop } from '../../../../shared/concurrency/event-loop-yield'
import {
  BotActivityRead,
  BotAvatarRead,
  BotAvatarUpload,
  BotChat,
  BotChatReset,
  BotDelete,
  BotDeletePlanRead,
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
import { runtimeBotChats, botOnAgent } from '../../../bots/chats/bot-chat-session'
import { readPairedBotRosters, withPairedBotRosters } from '../../../bots/hosts/paired-bot-rosters'
import { connectedClientRosters } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { clientAskCallerBotId } from '../../orchestration/federation/client-asks/client-ask-root-session'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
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
import { deleteBotHandler, readBotDeletePlan } from './bots/roster/delete-cleanup'
import { defineMethod, type RpcContext, notShared } from '../core'
import { botSkillProjectViews } from '../../../bots/skills/bot-skill-projects'
import { botOwnSkillsView } from '../../../bots/skills/bot-own-skills'
import { skillScanWithoutPaths } from '../../../bots/skills/skill-scan-without-paths'
import {
  teammateProjectChoices,
  teammateSkillRepoIds
} from '../../../bots/workspaces/bot-project-choices'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { startBotSessionForCaller } from '../../../bots/team-share/bot-share-session-start'
import {
  botShareScopedView,
  changedBotAnswer
} from '../../../bots/team-share/bot-share-scoped-view'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { FULL_ACCESS_SCOPED, MEMBER_FILTERED, MEMBER_SCOPED } from '../callers/rpc-method-callers'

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
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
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
    // Only a teammate's Orca asks: its owner's lists the projects itself.
    name: 'bots.projectChoices',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: FULL_ACCESS_SCOPED },
    params: BotChat,
    handler: ({ botId }, { runtime }) => {
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      return teammateProjectChoices(runtime, bot ?? {})
    }
  }),
  defineMethod({
    name: 'bots.skillProjects.scan',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotSkillProjectsScan,
    handler: async (params, context) => {
      const { runtime } = context
      const botOf = (id: string | undefined) =>
        runtime.parts.bots.records.list().find((entry) => entry.id === id)
      const bot = botOf(params.botId)
      const share = botShareScopeOf(context)
      // A teammate hears only of the projects they are offered, and those the shared bot has.
      const shared = botOf(share?.botId)
      const offered = share
        ? teammateSkillRepoIds(teammateProjectChoices(runtime, shared ?? {}), shared)
        : null
      const repos = runtime.parts.catalog.listRepos()
      const [projects, own] = await Promise.all([
        botSkillProjectViews(
          params.repoIds,
          offered ? repos.filter(({ id }) => offered.has(id)) : repos
        ),
        bot ? botOwnSkillsView(botHomeFolder(bot)) : undefined
      ]).catch((error: unknown) => {
        if (!share) {
          throw error
        }
        // The error may name the owner's folders, which stay on this computer.
        console.warn('[bots] could not read skills for a teammate', { botId: share.botId, error })
        throw new Error('The skills can’t be read right now.')
      })
      const scan: RpcResultByMethod['bots.skillProjects.scan'] = own
        ? { projects, own }
        : { projects }
      return share ? skillScanWithoutPaths(scan) : scan
    }
  }),
  defineMethod({
    name: 'bots.avatar.upload',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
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
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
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
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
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
      // A paired computer lists this host's bots, but deleting one is the host owner's call. A
      // windowless server has no other place to delete from, so its owner's paired clients may.
      if (
        context.pairedDeviceId !== undefined &&
        context.clientKind !== 'mobile' &&
        !context.runtime.parts.host.servesWithoutWindow()
      ) {
        throw new BotFailureError('deleteOnOwningComputer')
      }
      return deleteBotHandler(params, context.runtime)
    }
  }),
  defineMethod({
    name: 'bots.deletePlan',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotDeletePlanRead,
    handler: ({ botId }, context) => {
      ownerOnly(context, 'Only your owner deletes a bot, in Orca.')
      return readBotDeletePlan(context.runtime, botId)
    }
  }),
  ...BOT_KICKOFF_METHODS,
  defineMethod({
    name: 'bots.chat.reset',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotChatReset,
    handler: newHomeChat
  }),
  defineMethod({
    // A new conversation beside the Chat, started the way the bot's thread sessions are.
    name: 'bots.session.start',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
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
      // A teammate picks from the agents the owner's + menu offers, and no other.
      if (
        share &&
        onAgent.agent !== bot.agent &&
        !(await hostOffersNewChatAgent(runtime, onAgent.agent))
      ) {
        throw new Error('agent_not_offered')
      }
      const tabGroupId = share ? undefined : params.tabGroupId
      const sessionId = await startBotSessionForCaller(runtime, onAgent, share, {
        newChatId: params.newChatId,
        tabGroupId
      })
      // Echo the group so only a compatible host receives it on a missing-tab reveal.
      return { sessionId, ...(tabGroupId ? { tabGroupId } : {}) }
    }
  })
]
