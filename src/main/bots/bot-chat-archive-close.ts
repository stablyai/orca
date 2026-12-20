import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from './bot-background-run-records'
import { isThreadLinkedChat, sideChatOwesNothingSync } from './bot-finished-chat-close'
import { hasQueuedRecoverableSubmission } from './bot-finished-chat-eligibility'
import { sideChatBoundAutomations } from './bot-side-chat-handover'

export type BotChatCloseRefusal =
  | 'active'
  | 'automation-linked'
  | 'background-run'
  | 'current'
  | 'group'
  | 'home'
  | 'linked'
  | 'not-found'
  | 'open-items'
  | 'queued'
  | 'subscriber'
  | 'teammate-held'
  | 'uncertain'
  | 'unfinished-work'
  | 'wrong-bot'

export type BotChatCloseOutcome =
  | { chatId: string; status: 'closed' }
  | { chatId: string; status: 'already-closed' }
  | { chatId: string; status: 'refused'; reason: BotChatCloseRefusal }

const refused = (chatId: string, reason: BotChatCloseRefusal): BotChatCloseOutcome => ({
  chatId,
  status: 'refused',
  reason
})

function hasTeammateHold(runtime: OrcaRuntimeService, sessionId: string): boolean {
  return (
    runtime.teammateChatTabSessionIds?.().has(sessionId) ??
    runtime.chatTabPeople(sessionId).some((person) => person !== 'owner')
  )
}

/** Owner-approved manual archive with per-chat reasons; completed items are not required. */
export async function closeBotChatForArchive(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  currentChatId?: string
): Promise<BotChatCloseOutcome> {
  if (isBotGroupMemberSession(chatId)) {
    return refused(chatId, 'group')
  }
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return refused(chatId, 'uncertain')
  }
  if (!isOrcaSessionId(chatId)) {
    return refused(chatId, 'not-found')
  }
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    return refused(chatId, 'not-found')
  }
  const store = readAgentSessionRecordStore()
  if (!store) {
    return refused(chatId, 'uncertain')
  }
  const resolved = resolveLineageRunningSession(store, chatId)
  if (resolved.kind !== 'here') {
    return refused(chatId, resolved.kind === 'unverifiable' ? 'uncertain' : 'not-found')
  }
  const { record, sessionId } = resolved
  if (!isOrcaSessionId(sessionId)) {
    return refused(chatId, 'not-found')
  }
  const rootId = canonicalOrcaSessionId(sessionId, store)
  if (botHomeOfSession(bot, rootId, createChatOrcaSessionIdResolver(store)) !== null) {
    return refused(chatId, 'home')
  }
  if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(rootId)) {
    return refused(chatId, 'group')
  }
  if (!botOfHomeWorkspace([bot], record.location.workspaceId)) {
    return refused(chatId, 'wrong-bot')
  }
  if (isBotBackgroundRun(runtime.lookAround, record)) {
    return refused(chatId, 'background-run')
  }
  if (
    currentChatId &&
    isOrcaSessionId(currentChatId) &&
    canonicalOrcaSessionId(currentChatId, store) === rootId
  ) {
    return refused(chatId, 'current')
  }
  if (sessionTabPlaceCheck(store)(sessionId) === 'closed') {
    return { chatId, status: 'already-closed' }
  }
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>([...fromIds, chatId])
  const chatIds = [...matchIds]
  if (isThreadLinkedChat(runtime, chatIds)) {
    return refused(chatId, 'linked')
  }
  if (host.reads.subscriberCount(sessionId) > 0) {
    return refused(chatId, 'subscriber')
  }
  if (hasTeammateHold(runtime, sessionId)) {
    return refused(chatId, 'teammate-held')
  }
  const automations = runtime.listAutomations?.() ?? []
  if (sideChatBoundAutomations(automations, bot.id, matchIds).length > 0) {
    return refused(chatId, 'automation-linked')
  }
  if (!sideChatOwesNothingSync(runtime, bot.id, fromIds, matchIds)) {
    return refused(chatId, 'unfinished-work')
  }
  const itemsRev = runtime.botItems?.itemWrites?.value
  try {
    const itemsStore = await runtime.botItems?.existingStore?.()
    if (itemsStore && (await itemsStore.openInChats(bot.id, chatIds, 1)).total !== 0) {
      return refused(chatId, 'open-items')
    }
  } catch {
    return refused(chatId, 'uncertain')
  }
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return refused(chatId, 'queued')
  }
  const recheck = (): boolean => {
    const live = resolveLineageRunningSession(store, sessionId)
    const liveBot = runtime.bots.list().find((entry) => entry.id === botId)
    return (
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      liveBot !== undefined &&
      botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) === null &&
      !isBotGroupMemberSession(sessionId) &&
      !isBotGroupMemberSession(rootId) &&
      botOfHomeWorkspace([liveBot], live.record.location.workspaceId) !== null &&
      !isBotBackgroundRun(runtime.lookAround, live.record) &&
      sessionTabPlaceCheck(store)(sessionId) !== 'closed' &&
      host.reads.subscriberCount(sessionId) === 0 &&
      !hasTeammateHold(runtime, sessionId) &&
      runtime.botItems?.itemWrites?.value === itemsRev &&
      !isThreadLinkedChat(runtime, chatIds) &&
      sideChatBoundAutomations(runtime.listAutomations?.() ?? [], liveBot.id, matchIds).length ===
        0 &&
      sideChatOwesNothingSync(runtime, liveBot.id, fromIds, matchIds)
    )
  }
  try {
    const outcome = await closeStructuredAgentSessionChild(sessionId, {
      runtime,
      closesHeldTab: true,
      afterClose: () => {
        if (hasTeammateHold(runtime, sessionId)) {
          throw new Error('A teammate opened this chat while the agent was closing.')
        }
      },
      admitClose: (work) => work.state === 'idle' && recheck()
    })
    if (!outcome.stopped) {
      return refused(chatId, 'active')
    }
    if (sessionTabPlaceCheck(store)(sessionId) !== 'closed') {
      return refused(chatId, 'uncertain')
    }
    if (hasTeammateHold(runtime, sessionId)) {
      await host.setSessionTabVisibility(sessionId, true).catch(() => undefined)
      return refused(chatId, 'uncertain')
    }
    return { chatId, status: 'closed' }
  } catch {
    return refused(chatId, 'uncertain')
  }
}
