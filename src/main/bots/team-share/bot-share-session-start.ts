// The owner opens a host tab. A teammate gets a chat in their own list, on their own computer.
import { randomUUID } from 'node:crypto'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { isFinalAgentSessionReadRefusal } from '#shared/agent-session/failures/structured-agent-session-read-refusal'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Bot } from '../../../shared/bot-types'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { requireStructuredHost, startBotSession } from '../chats/bot-chat-session'
import { showBotSessionTab } from '../chats/bot-session-tab-show'
import { openEmptyBotChat, runtimeBotChatTreeHost } from '../chat-tree/bot-chat-tree-host'
import { botChatRecordEmpty } from '../../runtime/rpc/methods/bots/chats/chat-list'
import { clearedInto } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botShareAsker, emptyChatReusableBy } from './bot-share-chats'
import { openBotShareNewChat } from './bot-share-new-chats'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import { teammateTabListKey } from './teammate-rules'

type ChatStart = { alwaysNew?: boolean; newChatId?: string; tabGroupId?: string }

function isMissingOrUnreadableChatError(error: unknown): boolean {
  if (!(error instanceof AgentSessionRefusalError)) {
    return false
  }
  return (
    isFinalAgentSessionReadRefusal(error.refusal) ||
    (error.refusal.code === 'agent_session_identity_required' &&
      error.refusal.details?.reason === 'recordMissing')
  )
}

async function isEmptyReservedChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionId: string,
  tabGroupId?: string
): Promise<boolean> {
  const host = await requireStructuredHost(runtime)
  const { store } = host.deps
  if (store.deletedChats?.hasSession(sessionId)) {
    return false
  }
  const record = store.getConversation(sessionId)
  if (
    !record ||
    record.provider !== bot.agent ||
    record.stagedTargetSelection !== undefined ||
    !botChatRecordEmpty(record) ||
    record.neverStarted === false ||
    clearedInto(record) !== null ||
    record.providerContextBoundary !== undefined ||
    record.rewind !== undefined ||
    record.chatMove !== undefined
  ) {
    return false
  }
  // A message just sent or queued on the computer may sit in the journal before `lastTurn` is written.
  if (typeof host.conversation === 'function') {
    try {
      const session = await host.conversation(sessionId)
      const [content, queued] = await Promise.all([
        session.journal.reads.savedContent(),
        session.journal.queuedMessages.list()
      ])
      if (content !== 'empty' || queued.length > 0) {
        return false
      }
    } catch (error) {
      if (isMissingOrUnreadableChatError(error)) {
        return false
      }
      throw error
    }
  }
  if (store.isSessionTabVisible?.(sessionId) === false) {
    await showBotSessionTab(runtime.parts.chats, bot, sessionId, {
      placement: tabGroupId ? { groupId: tabGroupId } : undefined
    }).catch((error: unknown) => console.error('[bots] reused chat tab was not opened:', error))
  }
  return true
}

export async function startBotSessionForCaller(
  runtime: OrcaRuntimeService,
  bot: Bot,
  scope: BotShareCallerScope | null,
  options: ChatStart
): Promise<string> {
  const { newChatId } = options
  const start = (reuse: boolean, excludedSessionId?: string) =>
    startNewBotSession(runtime, bot, scope, options, reuse, excludedSessionId)
  if (!newChatId) {
    return await start(!options.alwaysNew)
  }
  const viewer = scope?.viewedBy
  return await openBotShareNewChat(
    runtime.parts.orchestration.getOrchestrationDb(),
    scope && viewer
      ? {
          botId: bot.id,
          accountId: viewer === 'owner' ? 'owner' : viewer.accountId,
          newChatId,
          list: teammateTabListKey(scope)
        }
      : {
          botId: bot.id,
          accountId: scope?.accountId ?? null,
          newChatId,
          // In the owner's workspace the same id opens a chat apart from their own list's.
          ...(scope?.viewsOwnerList ? { list: 'owner' } : {})
        },
    start,
    !scope
      ? (sessionId) => isEmptyReservedChat(runtime, bot, sessionId, options.tabGroupId)
      : undefined
  )
}

async function startNewBotSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  scope: BotShareCallerScope | null,
  { newChatId, tabGroupId, alwaysNew }: ChatStart,
  reuse: boolean,
  excludedSessionId?: string
): Promise<string> {
  if (scope?.viewsOwnerList) {
    // Their chat beside the owner's: theirs, listed with his; no one's empty chat is reused.
    return await startBotSession(runtime, bot, {
      alwaysNew,
      actsFor: { actsFor: [botShareAsker(bot, scope)], listHolder: 'owner' }
    })
  }
  const viewer = scope?.viewedBy
  if (scope && viewer) {
    // The viewer's chat beside theirs: the viewer's, listed with theirs; no one's empty chat is reused.
    return await startBotSession(runtime, bot, {
      alwaysNew,
      actsFor: {
        actsFor:
          viewer === 'owner' ? [...OWNER_ACTS_FOR] : [botShareAsker(bot, { ...scope, ...viewer })],
        listHolder: teammateTabListKey(scope)
      }
    })
  }
  if (reuse) {
    const baseReusable = emptyChatReusableBy(runtime, scope)
    const empty = await openEmptyBotChat(
      runtimeBotChatTreeHost(runtime),
      bot,
      excludedSessionId
        ? (chatId, id) => chatId !== excludedSessionId && baseReusable(chatId, id)
        : baseReusable,
      { tabGroupId, newChatId }
    ).catch((error: unknown) => {
      if (newChatId) {
        throw error
      }
      console.error('[bots] failed to look for an empty chat to reuse:', error)
      return null
    })
    if (empty !== null) {
      if (!scope && newChatId) {
        if (await isEmptyReservedChat(runtime, bot, empty, tabGroupId)) {
          return empty
        }
      } else {
        if (!scope) {
          await showBotSessionTab(runtime.parts.chats, bot, empty, {
            placement: tabGroupId ? { groupId: tabGroupId } : undefined
          }).catch((error: unknown) =>
            console.error('[bots] reused chat tab was not opened:', error)
          )
        }
        return empty
      }
    }
  }
  const actsFor = scope ? [botShareAsker(bot, scope)] : [...OWNER_ACTS_FOR]
  const sessionId = newChatId ? randomUUID() : undefined
  try {
    return await startBotSession(runtime, bot, {
      alwaysNew,
      sessionId,
      actsFor: { actsFor, newChatId },
      tabGroupId
    })
  } catch (error) {
    // The final cursor or hydration read can fail after this chat was committed.
    if (sessionId && getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)) {
      return sessionId
    }
    throw error
  }
}
