// `bots.chats`: a bot's chats that mail can reach, newest first, so a bot can pick one by title and
// last ask and send it `--chat <id>`.
import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { BotChatOpen, BotChats, BotChatsSeen } from '../../../../shared/rpc-contract/bots-params'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { showBotSessionTab } from '../../../bots/chats/bot-session-tab-show'
import { withActiveBotChatWorkers } from '../../../bots/chat-tree/bot-chat-tree-host'
import { isOwnerWorkSession } from '../../../bots/team-share/work-person'
import { readActingSessionRecord } from '../orchestration/callers/orchestration-session-caller'
import { agentLaunchMovesHostWindow } from './agent-launch/agent-launch-tab-publication'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botChatForOpen } from './bots/chats/chat-reach'
import { botNamed, namedOrCallerBot } from './bots/access/caller-bot'
import { focusOpensBotGroupRoom } from './bots/chats/chat-group-room'
import { BOT_CHATS_CLOSE_METHOD } from './bots/chats/chats-close'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { readBotChats } from './bots/chats/chat-list'
import { MEMBER_SCOPED } from '../callers/rpc-method-callers'

/** Listing another bot's chats doesn't give an agent access to that bot's work. */
async function canListChatWorkers(
  context: RpcContext,
  caller: string | undefined,
  chats: readonly BotChatRow[]
): Promise<boolean> {
  if (
    !context.caller ||
    context.plugin ||
    context.clientKind === 'mobile' ||
    context.callerScope?.kind === 'mobile'
  ) {
    return false
  }
  const { runtime } = context
  const { agentSessionId, launchToken, terminalHandle, paneKey, host } =
    context.orchestrationCompatibilityEvidence ?? {}
  if (host || launchToken || context.orchestrationCaller?.kind === 'peer') {
    return false
  }
  const session = context.orchestrationCaller?.sessionId ?? agentSessionId
  if (caller || session) {
    // A bot's own structured chat carries no terminal. A worker can carry both identities.
    if (
      terminalHandle ||
      paneKey ||
      !session ||
      session !== caller ||
      !chats.some((chat) => chat.self && !chat.closed)
    ) {
      return false
    }
    // Only the optional projection needs a verified caller. A stale lease can still list chats.
    const acting = await readActingSessionRecord(runtime, session, 'bots.chats')
    return isOwnerWorkSession(runtime, acting.sessionId)
  }
  if (!terminalHandle && !paneKey) {
    return true
  }
  const { records, orchestration, agents } = runtime.parts
  const handle = paneKey ? records.getTerminalHandleForPaneKey(paneKey) : terminalHandle
  if (!handle || !records.resolveTerminalIdentity(handle).live) {
    return false
  }
  // A restart can remint the pane's handle while its shell keeps the old one.
  const { dispatchLookup } = orchestration.getOrchestrationDb()
  for (const id of new Set([handle, terminalHandle])) {
    if (
      id &&
      (records.teammateOfTerminalHandle(id) ||
        dispatchLookup.getLatestDispatchForTerminal(id, paneKey))
    ) {
      return false
    }
  }
  return !(await agents.isTerminalRunningAgent(handle))
}

const BOT_CHATS_METHOD = defineMethod({
  name: 'bots.chats',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotChats,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = namedOrCallerBot(params, context)
    // With the agent named, the claim only marks which row is the asking chat, so a paired client's
    // counts; a teammate's client asks from none (they reach every chat, rule 1).
    const share = botShareScopeOf(context)
    const asking = share
      ? undefined
      : (caller ?? (params.botId ? params.callerSessionId : undefined))
    const chats = await readBotChats(
      runtime,
      bot,
      asking ?? null,
      params.all ?? false,
      params.excludeWorkers ? 'chats' : 'sessions'
    )
    if (
      !params.includeActiveWorkers ||
      !params.excludeWorkers ||
      !chats.length ||
      share ||
      (params.callerSessionId && !caller) ||
      !(await canListChatWorkers(context, caller, chats).catch(() => false))
    ) {
      return { bot: bot.name, chats }
    }
    const linked = await withActiveBotChatWorkers(runtime, bot, chats).catch((error: unknown) => {
      console.warn('[bots] could not list active chat workers:', error)
      return chats
    })
    return { bot: bot.name, chats: linked }
  }
})

// Older clients need a successful empty count to clear their cached mailbox badge.
const BOT_CHATS_UNSEEN_METHOD = defineMethod({
  name: 'bots.chats.unseen',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: null,
  handler: (): { unseen: Record<string, number> } => ({ unseen: {} })
})

/** A reveal marks a thread seen; a client that activates the chat's open tab itself says so here. */
const BOT_CHATS_SEEN_METHOD = defineMethod({
  name: 'bots.chats.seen',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotChatsSeen,
  handler: (params, { runtime, callerScope }) => {
    params.sessionIds.forEach((sessionId) =>
      runtime.parts.bots.markBotThreadSeen(sessionId, callerScope)
    )
    return { ok: true as const }
  }
})

/** Gives a chat its tab back, whether it lost the tab (a restart can drop one) or was closed. */
const BOT_CHATS_OPEN_METHOD = defineMethod({
  name: 'bots.chats.open',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotChatOpen,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    // A look-around run only reads; opening a tab changes the owner's workspace.
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const raw = params.chatId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    const chat = await botChatForOpen(runtime, bot, chatId)
    if (!chat) {
      throw new InvalidArgumentError(
        `${bot.name} has no chat ${chatId}. \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)} --all\` lists them.`
      )
    }
    // The window follows a listed chat only when asked (#5435); a paired device's own view isn't moved.
    const focus = params.focus === true && agentLaunchMovesHostWindow(context)
    const opensRoom = focus && (await focusOpensBotGroupRoom(runtime, chat.sessionId))
    if (!opensRoom) {
      await showBotSessionTab(runtime.parts.chats, bot, chat.sessionId, { activate: focus })
    }
    if (focus) {
      runtime.parts.chats.focusLaunchedChatInHostWindow(
        folderWorkspaceKey(bot.folderWorkspaceId),
        chat.sessionId,
        { userInitiated: true, ...(opensRoom ? { roomMemberSessionId: chat.sessionId } : {}) }
      )
    }
    const opened = { bot: bot.name, chatId, sessionId: chat.sessionId, title: chat.title }
    return { ...opened, focused: focus, ...(opensRoom ? { opensRoom } : {}) }
  }
})

export const BOT_CHATS_METHODS = [
  BOT_CHATS_METHOD,
  BOT_CHATS_UNSEEN_METHOD,
  BOT_CHATS_SEEN_METHOD,
  BOT_CHATS_CLOSE_METHOD,
  BOT_CHATS_OPEN_METHOD
]
