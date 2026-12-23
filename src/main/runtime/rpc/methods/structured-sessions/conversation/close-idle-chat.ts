import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  sideChatBoundAutomations,
  chatOwesNoOrchestrationWork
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
import type { RpcContext } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'

export async function closeIdleChat(requestedId: string, ctx: RpcContext) {
  const { runtime } = ctx
  await requireInstalledStructuredHost(ctx, requestedId)
  const store = readAgentSessionRecordStore()
  const target = resolveLineageRunningSession(store, requestedId)
  const refusal = (reason: string) => {
    const liveSessionId = target.kind === 'here' ? target.sessionId : null
    return new OrchestrationError(
      'invalid_argument',
      `Chat ${liveSessionId ?? requestedId} was not stopped. ${reason}`,
      {
        sessionId: requestedId,
        liveSessionId,
        outcome: 'refused',
        effectsApplied: false,
        stopped: false,
        tabRetired: false
      }
    )
  }
  if (!store || target.kind !== 'here') {
    throw refusal('No matching current chat on this host. Check the exact chat ID.')
  }
  const sessionId = target.sessionId
  const host = requireStructuredSessionHost(ctx, sessionId)
  const rootOf = createChatOrcaSessionIdResolver(store)
  const bot = botOfSession(runtime.bots, sessionId, host)
  const home = () =>
    runtime.bots.list().some((b) => botHomeOfSession(b, sessionId, rootOf) !== null)
  if (home()) {
    throw refusal('A bot Home Chat cannot be closed.')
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
        sideChatBoundAutomations(runtime.listAutomations?.() ?? [], bot.id, ids).length === 0) &&
      chatOwesNoOrchestrationWork(
        runtime.getExistingOrchestrationDb(),
        chain.lineage.filter(isOrcaSessionId)
      ) &&
      !isBotBackgroundRun(runtime.lookAround, live.record) &&
      owned() &&
      open() &&
      !home()
    )
  }
  if (!eligible()) {
    throw refusal('Only an open personal chat or bot side chat can be closed.')
  }
  const work = await host.currentWorkAtRest(sessionId)
  if (work?.hasActionablePrompt()) {
    throw refusal('This chat is waiting for an answer. Answer it before closing.')
  }
  if (!work || work.working() || work.owesAnySend()) {
    throw refusal('This chat is working or cannot be confirmed idle.')
  }
  const itemWrites = runtime.botItems.itemWrites.value
  const { lineage } = resolveLineageRunningSession(store, root)
  if (bot) {
    const items = await runtime.botItems
      .existingStore()
      .then((db) => db?.openInChats(bot.id, lineage, 1))
      .catch(() => {
        throw refusal('Its to-do items could not be checked. Try again.')
      })
    if (items?.total) {
      throw refusal(
        'This chat still has open to-do items. Finish, cancel or move them to another chat first.'
      )
    }
  }
  // Recheck under the session lane so a turn or question arriving during the read wins.
  let admitted = false
  let stopped = false
  let cleanupFailed = false
  const partial = (items?: 'open' | 'unchecked') => {
    const tabRetired = !open()
    return new OrchestrationError(
      'invalid_argument',
      items === 'open'
        ? `Chat ${sessionId} stopped, but a to-do item was added to it during the stop. Finish, cancel or move its open items.`
        : items === 'unchecked'
          ? `Chat ${sessionId} stopped, but its to-do items changed during the stop and could not be checked.`
          : tabRetired
            ? `Chat ${sessionId} stopped and its tab retired, but cleanup or history could not be confirmed.`
            : `Chat ${sessionId} stopped but its tab is still open. Check the tab before retrying.`,
      {
        sessionId: requestedId,
        liveSessionId: sessionId,
        outcome: 'partial',
        effectsApplied: true,
        stopped: true,
        tabRetired,
        ...(items ? { items } : {})
      }
    )
  }
  // Admission saw no new item writes, but an item can still land on this chat before the stop
  // finishes. A closed receipt must not hide it: reread only when a write happened.
  const itemsAfterStop = async (botId: string): Promise<'open' | 'unchecked' | null> => {
    if (runtime.botItems.itemWrites.value === itemWrites) {
      return null
    }
    try {
      const db = await runtime.botItems.existingStore()
      return (await db?.openInChats(botId, lineage, 1))?.total ? 'open' : null
    } catch {
      return 'unchecked'
    }
  }
  try {
    await closeStructuredAgentSessionChild(sessionId, {
      runtime,
      closesHeldTab: true,
      admitClose: (state) => {
        admitted =
          state.sessionId === sessionId &&
          state.state === 'idle' &&
          (!bot || runtime.botItems.itemWrites.value === itemWrites) &&
          eligible()
        return admitted
      },
      onStopped: (failure) => {
        stopped = true
        cleanupFailed = failure !== undefined
      }
    })
  } catch (error) {
    if (stopped) {
      throw partial()
    }
    throw error
  }
  if (!admitted) {
    throw refusal('Idle close was not confirmed. Check for new work or a pending question.')
  }
  if (!stopped) {
    throw new OrchestrationError(
      'invalid_argument',
      `Stop of chat ${sessionId} was not confirmed. Check its state before retrying.`,
      { sessionId: requestedId, liveSessionId: sessionId, outcome: 'unknown' }
    )
  }
  const items = bot ? await itemsAfterStop(bot.id) : null
  if (items) {
    throw partial(items)
  }
  if (cleanupFailed || open() || !host.deps.store.getConversation(sessionId)) {
    throw partial()
  }
  return {
    ok: true as const,
    closed: true as const,
    sessionId: requestedId,
    liveSessionId: sessionId
  }
}
