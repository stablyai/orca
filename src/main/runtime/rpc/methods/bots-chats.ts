// `bots.chats`: a bot's chats that mail can reach, newest first, so a bot can pick one by title and
// last ask and send it `--chat <id>`.
import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { BotChatOpen, BotChats, BotChatsSeen } from '../../../../shared/rpc-contract/bots-params'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '../../../../shared/bots/chats/bot-chat-row'
import { showBotSessionTab } from '../../../bots/chats/bot-session-tab-show'
import { agentLaunchMovesHostWindow } from './agent-launch/agent-launch-tab-publication'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botChatForOpen } from './bots/chats/chat-reach'
import { botNamed, namedOrCallerBot } from './bots/access/caller-bot'
import { chatsOfMembersTurn } from './bots/access/member-turn'
import { focusOpensBotGroupRoom } from './bots/chats/chat-group-room'
import { BOT_CHATS_CLOSE_METHOD } from './bots/chats/chats-close'
import { BOT_CHATS_SHARE_METHOD } from './bots/chats/chat-share'
import {
  botShareScopeOf,
  botShareSeesChat,
  readsAllChats
} from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { readBotChats } from './bots/chats/chat-list'
import { isAgentRpcCaller, resolveRpcCallerIdentity } from '../callers/rpc-caller-identity'
import { MEMBER_SCOPED } from '../callers/rpc-method-callers'

const BOT_CHATS_METHOD = defineMethod({
  name: 'bots.chats',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotChats,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller, callerBot } = namedOrCallerBot(params, context)
    const scope = botShareScopeOf(context)
    // With the agent named, the claim only marks which row is the asking chat, so a paired client's
    // counts; a teammate's client asks from none.
    const asking = scope
      ? undefined
      : (caller ?? (params.botId ? params.callerSessionId : undefined))
    const sees = scope
      ? !readsAllChats(scope) && ((chat: BotChatRow) => botShareSeesChat(runtime, scope, chat.id))
      : // What the bot runs itself; the owner's window sees them all, whoever wrote last.
        context.pairedDeviceId === undefined &&
        isAgentRpcCaller(resolveRpcCallerIdentity(context)) &&
        (await chatsOfMembersTurn(
          runtime,
          caller,
          callerBot?.id,
          context.orchestrationCompatibilityEvidence
        ))
    const chats = await readBotChats(
      runtime,
      bot,
      asking ?? null,
      params.all ?? false,
      params.excludeWorkers ? 'chats' : 'sessions'
    )
    return { bot: bot.name, chats: sees ? chats.filter(sees) : chats }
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
    runtime.parts.bots.botItems?.reminders?.start(bot.id, chat.sessionId)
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
  BOT_CHATS_SHARE_METHOD,
  BOT_CHATS_OPEN_METHOD
]
