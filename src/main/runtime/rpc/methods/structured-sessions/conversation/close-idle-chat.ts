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
import { requireStructuredSessionHost } from '../creation/structured-agent-session-gate'

export async function closeIdleChat(sessionId: string, ctx: RpcContext) {
  const { runtime } = ctx
  const host = requireStructuredSessionHost(ctx, sessionId)
  const store = readAgentSessionRecordStore()
  const target = resolveLineageRunningSession(store, sessionId)
  if (!store || target.kind !== 'here' || target.sessionId !== sessionId) {
    throw new InvalidArgumentError(
      'No matching current chat on this host. Check the exact chat ID.'
    )
  }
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
  if (
    !owned() ||
    !open() ||
    isBotGroupMemberSession(sessionId) ||
    (bot &&
      (isBotBackgroundRun(runtime.lookAround, target.record) ||
        isThreadLinkedChat(runtime, [rootOf(sessionId), sessionId])))
  ) {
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
    admitClose: (state) =>
      state.sessionId === sessionId &&
      state.state === 'idle' &&
      owned() &&
      open() &&
      !home() &&
      host.deps.store.getConversation(sessionId)?.currentFence === target.record.currentFence
  })
  if (!result.stopped || open() || !host.deps.store.getConversation(sessionId)) {
    throw new InvalidArgumentError(
      'Idle close was not confirmed. Check for new work or a pending question.'
    )
  }
  return { ok: true as const, closed: true as const, sessionId }
}
