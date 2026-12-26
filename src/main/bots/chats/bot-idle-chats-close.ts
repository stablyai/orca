// The owner's Close idle chats: every tabless side chat of one bot that the quiet close would take,
// without its 7-day wait. Home Chats, working chats and chats that owe anything stay open.
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../shared/bot-types'
import type { BotIdleChatsClose } from '../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readStructuredAgentSessionDetachedJobs } from '../../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { chatStatusInTurn } from '../../runtime/orchestration/terminal-authority/release/worker-auto-release-activity'
import {
  clearedInto,
  conversationRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  closeableBotChat,
  closeIdleFinishedChat,
  sideChatOwesNothingSync,
  type CloseableBotChat
} from './bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from './bot-finished-chat-eligibility'

async function idleBotChats(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  bot: Bot
): Promise<CloseableBotChat[]> {
  const store = host.deps.store
  const reader = conversationRecordReader(store)
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const teammateTabs = runtime.teammateChatTabSessionIds?.()
  // A chat with a tab is in use, so only background chats are candidates.
  const chats = store.listBackgroundSessionIds().flatMap((id) => {
    const record = isOrcaSessionId(id) ? store.getConversation(id) : undefined
    if (
      !record ||
      record.location.workspaceId !== home ||
      clearedInto(record) !== null ||
      (host.hasSession(id) && chatStatusInTurn(host.readStatusSummary(id)?.status))
    ) {
      return []
    }
    const chat = closeableBotChat(runtime, host, bot, reader, id, 'owner', teammateTabs)
    return chat && sideChatOwesNothingSync(runtime, bot.id, chat.fromIds, chat.matchIds)
      ? [chat]
      : []
  })
  const itemsStore = chats.length > 0 ? await runtime.botItems?.existingStore?.() : null
  const open = new Set(
    itemsStore
      ? (
          await itemsStore.chatsHoldingItems(
            bot.id,
            chats.flatMap((chat) => [...chat.matchIds])
          )
        ).withOpenItems
      : []
  )
  const idle: CloseableBotChat[] = []
  for (const chat of chats) {
    if (
      ![...chat.matchIds].some((id) => open.has(id)) &&
      !(await hasQueuedRecoverableSubmission(host, chat.sessionId)) &&
      (await readStructuredAgentSessionDetachedJobs(host.deps, chat.sessionId)) === 'none'
    ) {
      idle.push(chat)
    }
  }
  return idle
}

/** With `dryRun`, only counts the chats a close would take. Each close rechecks its chat. Null when
 *  this host's chats can't be changed (no chat host, or one a newer Orca wrote). */
export async function closeIdleBotChats(
  runtime: OrcaRuntimeService,
  bot: Bot,
  dryRun: boolean
): Promise<BotIdleChatsClose | null> {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return null
  }
  const chats = await idleBotChats(runtime, host, bot)
  if (dryRun) {
    return { closable: chats.length, closed: 0 }
  }
  const reader = conversationRecordReader(host.deps.store)
  let closed = 0
  for (const chat of chats) {
    try {
      if (await closeIdleFinishedChat(runtime, host, bot, reader, chat, 'owner')) {
        closed += 1
      }
    } catch (error: unknown) {
      host.deps.logger.warn('closing an idle bot chat failed', {
        scope: 'bot-idle-chats-close',
        sessionId: chat.sessionId,
        error
      })
    }
  }
  return { closable: chats.length, closed }
}
