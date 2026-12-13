// Closes an idle bot side chat on explicit user close; keeps busy, Home, thread, or work-holding chats in background.
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCloseCause } from '../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import {
  retireCapturedStructuredSessionSurface,
  structuredSessionSurfaceIsCurrent,
  type StructuredSessionSurface,
  type StructuredSessionSurfaceRuntime
} from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  canonicalOrcaSessionId,
  createChatOrcaSessionIdResolver
} from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { botChatRecordEmpty } from '../runtime/rpc/methods/bots-chats'
import { isBotBackgroundRun } from './bot-background-run-records'
import { isThreadLinkedChat, sideChatOwesNothingSync } from './bot-finished-chat-close'
import {
  hasQueuedRecoverableSubmission,
  isProtectedBackgroundRun
} from './bot-finished-chat-eligibility'
import { botOfSession } from './bot-session-tabs'
import { prepareClosingBotSideChatHandover } from './bot-side-chat-handover'

export type BotUserChatCloseRuntime = StructuredSessionSurfaceRuntime &
  Partial<
    Pick<
      OrcaRuntimeService,
      | 'bots'
      | 'botItems'
      | 'lookAround'
      | 'getExistingOrchestrationDb'
      | 'getOrchestrationDb'
      | 'listAutomations'
      | 'getExternalConversationSeam'
      | 'requireStore'
      | 'updateAutomation'
      | 'updateAutomations'
      | 'notifyMessageArrived'
    >
  >

/** Stops and ends an idle finished bot side chat on user close; backgrounds any chat that must stay open. */
export async function closeUserBotChat(
  host: StructuredAgentSessionHost,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  surface: StructuredSessionSurface | null,
  runtime: BotUserChatCloseRuntime
): Promise<{ committed: boolean; error?: unknown }> {
  if (!surface || !structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime)) {
    return { committed: false }
  }
  const handOver = prepareClosingBotSideChatHandover(host, sessionId, runtime)
  const stopped = await tryStopIdleBotSideChat(host, sessionId, cause, surface, runtime)
  const result = await retireCapturedStructuredSessionSurface(
    host,
    sessionId,
    surface,
    runtime,
    !stopped
  )
  if (stopped && result.committed) {
    await handOver?.()
  }
  return result
}

async function tryStopIdleBotSideChat(
  host: StructuredAgentSessionHost,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  surface: StructuredSessionSurface,
  runtime: BotUserChatCloseRuntime
): Promise<boolean> {
  if (
    host.deps.store.readOnly ||
    !isOrcaSessionId(sessionId) ||
    !runtime.bots ||
    (!runtime.getExistingOrchestrationDb && !runtime.getOrchestrationDb)
  ) {
    return false
  }
  const bot = botOfSession(runtime.bots, sessionId, host)
  if (!bot) {
    return false
  }
  const store = conversationRecordReader(host.deps.store)
  const resolved = resolveLineageRunningSession(store, sessionId)
  if (resolved.kind !== 'here' || resolved.sessionId !== sessionId) {
    return false
  }
  const rootId = canonicalOrcaSessionId(sessionId, store)
  const fromIds = [...new Set([rootId, sessionId])]
  const matchIds = new Set<string>(fromIds)
  const chatIds = [...matchIds]
  const backgroundRun =
    runtime.lookAround !== undefined && isBotBackgroundRun(runtime.lookAround, resolved.record)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration DB presence is verified above.
  const owesRuntime = runtime as OrcaRuntimeService
  const syncEligible = (liveBot: Bot, liveRecord: typeof resolved.record): boolean =>
    !botChatRecordEmpty(liveRecord) &&
    botHomeOfSession(liveBot, rootId, createChatOrcaSessionIdResolver(store)) === null &&
    !isBotGroupMemberSession(sessionId) &&
    !isBotGroupMemberSession(rootId) &&
    botOfHomeWorkspace([liveBot], liveRecord.location.workspaceId) !== null &&
    (!backgroundRun ||
      !isProtectedBackgroundRun(runtime.lookAround, liveBot.id, liveRecord, chatIds)) &&
    !runtime.chatTabPeople(sessionId).some((person) => person !== 'owner') &&
    !isThreadLinkedChat(runtime, chatIds) &&
    sideChatOwesNothingSync(owesRuntime, liveBot.id, fromIds, matchIds)

  if (!syncEligible(bot, resolved.record)) {
    return false
  }
  const itemsRev = runtime.botItems?.itemWrites?.value
  if (runtime.botItems?.existingStore) {
    try {
      const itemsStore = await runtime.botItems.existingStore()
      if (itemsStore && (await itemsStore.openInChats(bot.id, chatIds, 1)).total !== 0) {
        return false
      }
    } catch {
      return false
    }
  }
  if (await hasQueuedRecoverableSubmission(host, sessionId)) {
    return false
  }
  let admitted = false
  let closeError: unknown
  try {
    await host.close(sessionId, cause, (work) => {
      const liveBot = runtime.bots?.list().find((entry) => entry.id === bot.id)
      const live = resolveLineageRunningSession(store, sessionId)
      admitted =
        work.state === 'idle' &&
        liveBot !== undefined &&
        live.kind === 'here' &&
        live.sessionId === sessionId &&
        structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime) &&
        runtime.botItems?.itemWrites?.value === itemsRev &&
        syncEligible(liveBot, live.record)
      return admitted
    })
  } catch (error) {
    closeError = error
  }
  if (!admitted) {
    return false
  }
  if (closeError !== undefined) {
    host.deps.logger.warn('closing an idle bot side chat failed; keeping it in background', {
      scope: 'bot-user-chat-close',
      sessionId,
      error: closeError
    })
    return false
  }
  return getStructuredAgentSessionHost() === host
    ? structuredSessionCloseSettled(sessionId)
    : !host.hasSession(sessionId) &&
        !host.reads.agentStarting(sessionId) &&
        !host.reads.startWindingDown(sessionId)
}
