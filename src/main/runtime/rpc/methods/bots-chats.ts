// `bots.chats`: a bot's chats that mail can reach, newest first, so a bot can pick one by title and
// last ask and send it `--chat <id>`.
import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { BotChatOpen, BotChats, BotChatsSeen } from '../../../../shared/rpc-contract/bots-params'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { showBotSessionTab } from '../../../bots/chats/bot-session-tab-show'
import { agentLaunchMovesHostWindow } from './agent-launch/agent-launch-tab-publication'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { botChatForOpen } from './bots-chat-reach'
import { botNamed, namedOrCallerBot } from './bots-caller-bot'
import { BOT_CHATS_CLOSE_METHOD } from './bots-chats-close'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { readBotChats } from './bots-chat-list'
import { selectStructuredAgentContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'

// Read just the asking chat's current journal, even when /clear kept its old address.
async function addCallingChatContextUsage(chats: BotChatRow[]): Promise<void> {
  const self = chats.find((chat) => chat.self && !chat.closed)
  const host = getStructuredAgentSessionHost()
  if (!self || !host) {
    return
  }
  const running = resolveLineageRunningSession(readAgentSessionRecordStore(), self.id)
  if (
    running.kind !== 'here' ||
    !host.deps.agents.capabilities(running.record.provider)?.contextUsage
  ) {
    return
  }
  const { sessionId } = running
  // A turn can flush this reading and drop it from memory while the journal read is in flight.
  const live = host.reads.liveContextUsage(sessionId)
  const saved = await journalSqlReads(host.deps.journalDatabase.readers, sessionId)
    .optionsContext(live?.used?.kind === 'estimate' ? true : 'percentage')
    .catch(() => undefined)
  const current = resolveLineageRunningSession(readAgentSessionRecordStore(), self.id)
  if (
    current.kind !== 'here' ||
    current.sessionId !== sessionId ||
    current.record.providerContextBoundary?.operationId !==
      running.record.providerContextBoundary?.operationId
  ) {
    return
  }
  const usage = selectStructuredAgentContextUsage([], saved?.contextUsage, 0, live)
  if (usage) {
    self.contextUsedPercent = usage.percentage
  }
}

const BOT_CHATS_METHOD = defineMethod({
  name: 'bots.chats',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotChats,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = namedOrCallerBot(params, context)
    // With the agent named, the claim only marks which row is the asking chat, so a paired client's
    // counts; a teammate's client asks from none (they reach every chat, rule 1).
    const asking = botShareScopeOf(context)
      ? undefined
      : (caller ?? (params.botId ? params.callerSessionId : undefined))
    const chats = await readBotChats(
      runtime,
      bot,
      asking ?? null,
      params.all ?? false,
      params.excludeWorkers ? 'chats' : 'sessions'
    )
    if (params.includeContextUsage && caller) {
      await addCallingChatContextUsage(chats)
    }
    return { bot: bot.name, chats }
  }
})

// Older clients need a successful empty count to clear their cached mailbox badge.
const BOT_CHATS_UNSEEN_METHOD = defineMethod({
  name: 'bots.chats.unseen',
  ...notShared('workspace'),
  params: null,
  handler: (): { unseen: Record<string, number> } => ({ unseen: {} })
})

/** A reveal marks a thread seen; a client that activates the chat's open tab itself says so here. */
const BOT_CHATS_SEEN_METHOD = defineMethod({
  name: 'bots.chats.seen',
  ...notShared('workspace'),
  params: BotChatsSeen,
  handler: (params, { runtime, callerScope }) => {
    params.sessionIds.forEach((sessionId) => runtime.markBotThreadSeen(sessionId, callerScope))
    return { ok: true as const }
  }
})

/** Gives a chat its tab back, whether it lost the tab (a restart can drop one) or was closed. */
const BOT_CHATS_OPEN_METHOD = defineMethod({
  name: 'bots.chats.open',
  ...notShared('workspace'),
  params: BotChatOpen,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    // A look-around run only reads; opening a tab changes the owner's workspace.
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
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
    await showBotSessionTab(runtime, bot, chat.sessionId, { activate: focus })
    if (focus) {
      runtime.focusLaunchedChatInHostWindow(
        folderWorkspaceKey(bot.folderWorkspaceId),
        chat.sessionId
      )
    }
    return { bot: bot.name, chatId, sessionId: chat.sessionId, title: chat.title, focused: focus }
  }
})

export const BOT_CHATS_METHODS = [
  BOT_CHATS_METHOD,
  BOT_CHATS_UNSEEN_METHOD,
  BOT_CHATS_SEEN_METHOD,
  BOT_CHATS_CLOSE_METHOD,
  BOT_CHATS_OPEN_METHOD
]
