import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  sideChatBoundAutomations,
  sideChatOwesNoRunsOrAutomations
} from '../../../../../bots/bot-side-chat-active-runs'
import { botHomeOfSession } from '../../../../../../shared/bots/bot-home-of'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { isBotBackgroundRun } from '../../../../../bots/bot-background-run-records'
import { isThreadLinkedChat } from '../../../../../bots/bot-finished-chat-close'
import { closeStructuredAgentSessionChild } from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'

export async function closeIdleChat(requestedId: string, ctx: RpcContext) {
  const { runtime } = ctx
  await requireInstalledStructuredHost(ctx, requestedId)
  const store = readAgentSessionRecordStore()
  const target = resolveLineageRunningSession(store, requestedId)
  if (!store || target.kind !== 'here') {
    throw new InvalidArgumentError(
      'No matching current chat on this host. Check the exact chat ID.'
    )
  }
  const sessionId = target.sessionId
  const host = requireStructuredSessionHost(ctx, sessionId)
  const rootOf = createChatOrcaSessionIdResolver(store)
  const bot = botOfSession(runtime.bots, sessionId, host)
  const home = () =>
    runtime.bots.list().some((b) => botHomeOfSession(b, sessionId, rootOf) !== null)
  if (home()) {
    throw new InvalidArgumentError('A bot Home Chat cannot be closed.')
  }
  const owned = () =>
    ctx.callerScope?.kind !== 'bot-share' &&
    runtime.chatTabPersonOf(sessionId) === 'owner' &&
    runtime.chatTabPeople(sessionId).every((person) => person === 'owner')
  const open = () =>
    host.isSessionTabVisible(sessionId) ||
    (!!bot && host.deps.store.isSessionInBackground(sessionId))
  const root = rootOf(sessionId)
  const eligible = () => {
    const live = resolveLineageRunningSession(store, requestedId)
    const chain = resolveLineageRunningSession(store, root)
    const ids = new Set(chain.lineage)
    return (
      chain.kind === 'here' &&
      chain.sessionId === sessionId &&
      ids.has(requestedId) &&
      live.kind === 'here' &&
      live.sessionId === sessionId &&
      live.record.currentFence === target.record.currentFence &&
      createChatOrcaSessionIdResolver(store)(sessionId) === root &&
      !isBotGroupMemberSession(root) &&
      !isBotGroupMemberSession(sessionId) &&
      !isThreadLinkedChat(runtime, chain.lineage) &&
      // Handover can rewrite even disabled schedules. Leave all saved destinations intact.
      (!bot ||
        (sideChatBoundAutomations(runtime.listAutomations?.() ?? [], bot.id, ids).length === 0 &&
          sideChatOwesNoRunsOrAutomations(
            runtime.getExistingOrchestrationDb(),
            [],
            bot.id,
            chain.lineage.filter(isOrcaSessionId),
            ids
          ))) &&
      !isBotBackgroundRun(runtime.lookAround, live.record) &&
      owned() &&
      open() &&
      !home()
    )
  }
  if (!eligible()) {
    throw new InvalidArgumentError('Only an open personal chat or bot side chat can be closed.')
  }
  const work = await host.currentWorkAtRest(sessionId)
  if (work?.hasActionablePrompt()) {
    throw new InvalidArgumentError('This chat is waiting for an answer. Answer it before closing.')
  }
  if (!work || work.working() || work.owesAnySend()) {
    throw new InvalidArgumentError('This chat is working or cannot be confirmed idle.')
  }
  // Recheck under the session lane so a turn or question arriving during the read wins.
  const result = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    closesHeldTab: true,
    admitClose: (state) => state.sessionId === sessionId && state.state === 'idle' && eligible()
  })
  if (!result.stopped || open() || !host.deps.store.getConversation(sessionId)) {
    throw new InvalidArgumentError(
      'Idle close was not confirmed. Check for new work or a pending question.'
    )
  }
  return {
    ok: true as const,
    closed: true as const,
    sessionId: requestedId,
    liveSessionId: sessionId
  }
}
