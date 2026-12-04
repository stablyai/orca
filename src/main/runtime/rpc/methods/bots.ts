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
  type BotChatResetParams,
  type BotUpdateParams
} from '../../../../shared/rpc-contract/bots-params'
import {
  BotSlackIconUpload,
  BotSlackIconWanted
} from '../../../../shared/rpc-contract/bot-avatar-params'
import { googleSetupRuns } from '../../../google/google-setup-runs'
import { readSharedBotActivity } from '../../../bots/bot-activity-host'
import { runtimeBotChats, startBotSession, botOnAgent } from '../../../bots/bot-chat-session'
import { readPairedBotRosters, withPairedBotRosters } from '../../../bots/paired-bot-rosters'
import { connectedClientRosters } from '../../orchestration/federation/client-asks/client-ask-listeners'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { openEmptyBotChat, runtimeBotChatTreeHost } from '../../../bots/bot-chat-tree-host'
import { forgetDeletedBotTools } from './bots-tools'
import { composioBotsOf } from './bots-composio'
import { ownerOnly } from './bots-caller-gates'
import { BOT_CREATE_METHOD } from './bots-create'
import { BOT_AGENT_CHOICES_METHOD } from './bots-agent-choices'
import { BOT_CHATS_METHODS, botChatsSummary, readBotChats } from './bots-chats'
import { BOT_CHAT_TREE_METHODS } from './bots-chat-tree'
import { BOT_MEMORY_METHODS } from './bots-memory'
import { BOT_KICKOFF_METHODS } from './bots-kickoff'
import { namedOrCallerBot } from './bots-caller-bot'
import { releaseDeletedBotLinks } from './bots-home-release'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { releaseHeldBotMail } from '../../../bots/bot-paused-mail'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { botSkillProjectViews, relinkBotSkills } from '../../../bots/bot-skill-projects'
import { botOwnSkillsView, linkBotOwnSkills } from '../../../bots/bot-own-skills'
import { botHomeFolder } from '../../../bots/bot-home'
import { listedBotsFacts } from './bots-list-facts'
import { normalizeBotSidebarView } from '../../../../shared/bots/bot-sidebar-view'
import { squadForBotKey } from '../../../../shared/bots/bot-squads'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { OWNER_ACTS_FOR } from '../../../../shared/bots/bot-acts-for'
import { readRuntimeBotSquads, removeDeletedBotFromSquads } from './bots-squads'
import { orcaSignInServer } from '../../../bots/orca-sign-in-server'
import { refuseUnsavedFolderDrafts } from '../../repositories/folder-workspace-deletion'

async function updateBot(params: BotUpdateParams, context: RpcContext) {
  if (params.updates.slackMirror !== undefined) {
    ownerOnly(context, 'Only the owner can change what posts to Slack')
  }
  const { members, addMembers: added, permissionMode } = params.updates
  if (members !== undefined || added !== undefined || permissionMode !== undefined) {
    ownerOnly(context, 'Only your owner changes your Who can ask or permissions, in Orca.')
  }
  const bot = await context.runtime.bots.update(params.botId, params.updates)
  if (params.updates.skillProjects !== undefined) {
    // Replies after the links and caches change, so a `/` menu opened next lists them.
    await relinkBotSkills(bot, context.runtime.listRepos())
  }
  if (params.updates.agent !== undefined) {
    void linkBotOwnSkills(botHomeFolder(bot), { agent: bot.agent }).catch(() => {})
  }
  if (params.updates.paused === true) {
    await dropUnreadBotRequests(context.runtime, bot.id, 'paused')
  } else if (params.updates.paused === false && !bot.paused) {
    // Every resume, not only a seen transition: a pause still being saved reads as unpaused here.
    releaseHeldBotMail(context.runtime, bot)
  }
  const { removeMember, removeMembers = [], addMembers = [] } = params.updates
  // Who can ask decides who may make this host run commands, so the device that changed it is kept on record.
  const changes = [
    ...[...(removeMember ? [removeMember] : []), ...removeMembers].map((key) => ({
      change: 'removed',
      key
    })),
    ...addMembers.map((member) => ({ change: 'added', key: member }))
  ]
  for (const { change, key } of changes) {
    console.info(`[bots] person ${change} ${change === 'added' ? 'to' : 'from'} Who can ask`, {
      botId: params.botId,
      source: key.source ?? 'slack',
      memberId: key.id,
      deviceId: context.pairedDeviceId ?? null
    })
  }
  return { bot }
}

/** New Home Chat: from Orca, a script, or the bot's own Home Chat, whatever started its turn. */
async function newHomeChat(params: BotChatResetParams, context: RpcContext) {
  const { runtime } = context
  runtime.bots.assertEnabled()
  const { bot, caller, callerBot } = namedOrCallerBot(params, context)
  // Another chat ending this one's Home Chat would cut off a conversation it isn't part of.
  if (caller && callerBot && (callerBot.id !== bot.id || caller !== bot.chatSessionId)) {
    throw new InvalidArgumentError('Only the bot’s own Home Chat can start a new Home Chat.')
  }
  // Its old Chat's queued messages move over; bot requests it never read are dropped.
  const sessionId = await runtimeBotChats(runtime).reset(bot.id)
  return { sessionId }
}

// Off, nothing creates a bot or opens its Chat; listing, editing and deleting stay.
export const BOT_METHODS = [
  defineMethod({
    name: 'bots.list',
    permission: 'workspace',
    params: null,
    // webhooks: whether this host's Orca Cloud takes them, so a bot can be offered webhook.call;
    // threadReplies: whether it binds an event's run to its thread, for --results-to thread.
    // githubEvents2: whether it sends GitHub's newer events and label=, for trigger-options.
    // githubWorkflows: whether it sends github.workflow_finished, for trigger-options.
    // githubCiFinished: whether it sends github.ci_finished, for trigger-options and watch-pr.
    // waits: each bot's waits still waiting, for its row; needsYou: its unstale Needs you items, for phones.
    // connectorNeedsSignIn: Orca Cloud refused this host's sign-in, so nothing reaches its bots.
    // connectorStatus: signed out, needs sign-in (the app is signed in but the connector refuses it),
    // can't reach Orca Cloud, refused (connectorMessage says why), or ok; absent without Orca Cloud.
    // signInServer: this host's name when it is a headless server, whose signed-out copy names it;
    // null with a window (an older host omits it, so the CLI can't tell which).
    handler: async (_params, { runtime }) => {
      const webhooks = runtime.getWebhooks()
      const listing = runtime.bots.listing()
      const signInServer = orcaSignInServer(runtime)
      const ui = typeof runtime.getUIState === 'function' ? runtime.getUIState() : undefined
      return {
        ...listing,
        // An empty map, not an absent one, says this host keeps item marks: clients tell it from an older host.
        bots: listing.bots.map((bot) => ({
          ...bot,
          itemActivityMarks: bot.itemActivityMarks ?? {}
        })),
        // The host's Bot options and Squads, so a phone lists its bots as this sidebar does.
        botSidebarView: normalizeBotSidebarView(ui?.botSidebarView),
        botSquads: readRuntimeBotSquads(runtime),
        ...(listing.bots.length > 0 ? await listedBotsFacts(runtime) : {}),
        ...(webhooks ? { webhooks: webhooks.advertised() } : {}),
        ...(runtime.getConnectorCloud()?.botListFacts() ?? {
          threadReplies: false,
          githubEvents2: false,
          githubWorkflows: false,
          githubCiFinished: false
        }),
        signInServer
      }
    }
  }),
  defineMethod({
    name: 'bots.roster',
    permission: 'workspace',
    params: BotRoster,
    handler: async (params, context) => {
      const { runtime } = context
      // A session id names a chat only on its own host, so a paired client's claim names none.
      const caller =
        context.pairedDeviceId === undefined && params.callerSessionId
          ? botOfSession(runtime.bots, params.callerSessionId)
          : null
      const callerSessionId = caller ? params.callerSessionId : undefined
      const records = runtime.bots.list()
      // A paired client reads each server itself, so only a host's own callers fan out.
      const paired =
        params.allComputers && context.pairedDeviceId === undefined
          ? readPairedBotRosters(runtime).then((rosters) => {
              runtime.pairedBotRosters.remember(rosters, { complete: true })
              return rosters
            })
          : null
      const squads = readRuntimeBotSquads(runtime)
      const own = await Promise.all(
        (await runtime.bots.roster()).map(async (rosterEntry) => {
          const bot = records.find((record) => record.id === rosterEntry.id)
          // Unreadable chats leave the list printing, without that line.
          const chats =
            bot && !params.withoutChats
              ? await Promise.resolve()
                  .then(() => readBotChats(runtime, bot, callerSessionId ?? null))
                  .then(botChatsSummary)
                  .catch(() => null)
              : null
          const squad = squadForBotKey(squads, `${LOCAL_EXECUTION_HOST_ID}/${rosterEntry.id}`)
          const entry = {
            ...rosterEntry,
            ...(chats ? { chats } : {}),
            ...(squad ? { squad: { id: squad.id, name: squad.name } } : {})
          }
          return entry.id === caller?.id ? { ...entry, self: true as const } : entry
        })
      )
      const listed = paired ? withPairedBotRosters(own, await paired) : { bots: own }
      // Computers paired to this one, connected now, and the bots each lets this Orca's agents ask:
      // only for this host's own callers, so a paired computer reading it never lists itself.
      const clients = paired ? connectedClientRosters(runtime) : []
      return clients.length > 0 ? { ...listed, clients } : listed
    }
  }),
  BOT_CREATE_METHOD,
  BOT_AGENT_CHOICES_METHOD,
  ...BOT_CHATS_METHODS,
  ...BOT_CHAT_TREE_METHODS,
  ...BOT_MEMORY_METHODS,
  defineMethod({
    name: 'bots.update',
    permission: 'workspace',
    params: BotUpdate,
    handler: updateBot
  }),
  defineMethod({
    name: 'bots.skillProjects.scan',
    permission: 'workspace',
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
    permission: 'workspace',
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
    params: BotAvatarRead,
    handler: async (params, { runtime }) =>
      params.catalogRevision === undefined
        ? { png: (await runtime.bots.readAvatarImage(params.botId))?.toString('base64') ?? null }
        : runtime.bots.generationRevision(params.botId, params.catalogRevision, params.catalogEpoch)
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.wanted',
    permission: 'workspace',
    params: BotSlackIconWanted,
    handler: (params, { runtime }) => runtime.bots.slackIcons.wanted(params.botId, params.look)
  }),
  defineMethod({
    name: 'bots.avatar.slackIcon.upload',
    permission: 'workspace',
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
    params: BotActivityRead,
    handler: async (params, { runtime }) => ({
      activity: await readSharedBotActivity(runtime, params.botId)
    })
  }),
  defineMethod({
    name: 'bots.delete',
    permission: 'workspace',
    params: BotDelete,
    handler: async (params, { runtime }) => {
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (bot) {
        // Before anything goes: its home's purge would drop unsaved editor text, as on the desktop.
        refuseUnsavedFolderDrafts(runtime.requireStore(), bot.folderWorkspaceId)
        // Listed first so a crash mid-delete still cleans up; nothing goes while the bot is here.
        await composioBotsOf(runtime).willDelete(bot.id)
        await forgetDeletedBotTools(runtime, bot)
      }
      const deleted = await runtime.bots.delete(params)
      if (bot) {
        releaseDeletedBotLinks(runtime, bot)
        await composioBotsOf(runtime).forget(bot.id)
      }
      await dropUnreadBotRequests(runtime, params.botId, 'deleted')
      googleSetupRuns().forget(params.botId)
      removeDeletedBotFromSquads(runtime, params.botId)
      return deleted
    }
  }),
  ...BOT_KICKOFF_METHODS,
  defineMethod({
    name: 'bots.chat.reset',
    permission: 'workspace',
    params: BotChatReset,
    handler: newHomeChat
  }),
  defineMethod({
    // A new conversation beside the Chat, started the way the bot's thread sessions are.
    name: 'bots.session.start',
    permission: 'workspace',
    params: BotSessionStart,
    handler: async (params, { runtime }) => {
      runtime.bots.assertEnabled()
      const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const onAgent = botOnAgent(bot, params.agent)
      // Like a blank page: an empty chat already open is the new chat, not one more.
      const empty = await openEmptyBotChat(runtimeBotChatTreeHost(runtime), onAgent).catch(
        (error: unknown) => {
          console.error('[bots] failed to look for an empty chat to reuse:', error)
          return null
        }
      )
      // The owner's own chat, as Home Chat is: recorded so a /clear never leaves it unattributed.
      const actsFor = { actsFor: [...OWNER_ACTS_FOR] }
      return { sessionId: empty ?? (await startBotSession(runtime, onAgent, { actsFor })) }
    }
  })
]
