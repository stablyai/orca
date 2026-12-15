// Refreshes an already-open idle conversation from external provider history without starting
// a provider child or holding the conversation serialization lane across filesystem I/O.

import type { StructuredAgentSessionIdleSweep } from '../termination/structured-agent-session-idle-sweep'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type {
  AgentSessionConversationView,
  AgentSessionOwnerObservation
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import type {
  StructuredAgentSessionConversationOpenDeps,
  StructuredAgentSessionGoneRun
} from './structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import { structuredAgentSessionKeptAtOpen } from './structured-agent-session-kept-at-open'
import { createStructuredAgentSessionAtRestHistoryScheduler } from './structured-agent-session-at-rest-history-scheduler'
import { refreshIdleChildStructuredAgentSessionAtRestHistory } from './structured-agent-session-idle-child-history-refresh'
import type { AgentSessionSubscribeInput } from '../publication/subscribers/agent-session-subscribe-input'
import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'

export function isOwnerObservationAtRest(owner: AgentSessionOwnerObservation): boolean {
  return (
    !owner.unreconciled &&
    owner.claimStatus === 'released' &&
    owner.ownerProcess === null &&
    owner.reservedSpawnToken === null &&
    owner.handoffStage === null &&
    owner.handoffOperationId === null
  )
}

function activeNativeId(record: AgentSessionConversationView): string | null {
  return activeProviderContext(record).head?.handle.nativeId ?? null
}

function isRewindInFlight(record: AgentSessionConversationView): boolean {
  return record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded'
}

/** Re-asserts that the stored conversation still has the same fence, handle, and free owner. */
export function buildAtRestAuthorityCheck(
  store: Pick<StructuredAgentSessionConversationOpenDeps['store'], 'getConversation'> | undefined,
  record: AgentSessionConversationView,
  extraCheck?: () => void
): () => void {
  const initialNativeId = activeNativeId(record)
  return () => {
    extraCheck?.()
    if (keptRunningProviderRelayPid(record.sessionId) !== null) {
      throw new Error('session-kept-relay-active')
    }
    if (!store) {
      return
    }
    const latest = store.getConversation(record.sessionId)
    if (
      !latest ||
      latest.currentFence !== record.currentFence ||
      latest.provider !== record.provider ||
      activeNativeId(latest) !== initialNativeId ||
      isRewindInFlight(latest) ||
      !isOwnerObservationAtRest(latest.ownerObservation)
    ) {
      throw new Error('session-authority-changed')
    }
  }
}

export type RefreshOpenAtRestHistoryContext = {
  deps: Pick<StructuredAgentSessionConversationOpenDeps, 'store' | 'logger' | 'agents'> & {
    hasOpenDispatch?: (record: AgentSessionConversationView) => boolean
    adapter?: { holdsDispatch?: (id: string) => boolean }
  }
  sessions: Map<string, StructuredAgentSessionHostSession>
  isStarting: (id: string) => boolean
  runtimeState?: {
    hasDeliveryWork?: (id: string) => boolean
    acquireAborts?: { has: (id: string) => boolean }
    hasPendingIngress?: (id: string) => boolean
  }
  clientDelivery?: { childWorkOpen?: (id: string) => boolean }
  retireIdleChild?: StructuredAgentSessionIdleSweep['retireIdleChild']
  signal?: AbortSignal
}

export async function withAtRestProofSignal<T>(
  outer: AbortSignal | undefined,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error('at-rest-deadline')), timeoutMs)
  timer.unref?.()
  const onAbort = () => ctrl.abort(outer?.reason)
  outer?.addEventListener('abort', onAbort, { once: true })
  if (outer?.aborted) {
    onAbort()
  }
  try {
    return await waitForPromiseWithSignal(run(ctrl.signal), ctrl.signal)
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onAbort)
  }
}

export async function refreshOpenStructuredAgentSessionAtRestHistory(
  context: RefreshOpenAtRestHistoryContext,
  sessionId: string
): Promise<void> {
  const session = context.sessions.get(sessionId)
  const record = session ? context.deps.store.getConversation(sessionId) : null
  if (!session || !record) {
    return
  }
  if (session.child) {
    await refreshIdleChildStructuredAgentSessionAtRestHistory(context, sessionId, session, record, {
      isOwnerObservationAtRest,
      withAtRestProofSignal,
      reconcileAtRestSession
    })
    return
  }
  const adapter = context.deps.agents?.registration(record.provider)?.adapter
  if (
    !adapter?.reconcileAtRestHistory ||
    context.isStarting(sessionId) ||
    keptRunningProviderRelayPid(sessionId) !== null ||
    isRewindInFlight(record) ||
    !isOwnerObservationAtRest(record.ownerObservation)
  ) {
    return
  }
  if (await structuredAgentSessionKeptAtOpen(record)) {
    return
  }
  await reconcileAtRestSession(context, sessionId, session, record, adapter.reconcileAtRestHistory)
}

export async function reconcileAtRestSession(
  context: RefreshOpenAtRestHistoryContext,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionConversationView,
  reconcile: (input: StructuredAgentSessionGoneRun) => Promise<void>
): Promise<void> {
  const assertCurrent = buildAtRestAuthorityCheck(context.deps.store, record, () => {
    if (context.signal?.aborted || context.sessions.get(sessionId) !== session) {
      throw new Error('session-closed-or-replaced')
    }
    if (session.child || context.isStarting(sessionId)) {
      throw new Error('session-child-active')
    }
  })
  try {
    assertCurrent()
    await reconcile({
      record,
      journal: session.journal,
      logger: context.deps.logger,
      assertCurrent,
      ...(context.signal ? { signal: context.signal } : {})
    })
  } catch (error) {
    if (
      context.signal?.aborted ||
      (error instanceof Error && error.message.startsWith('session-'))
    ) {
      return
    }
    context.deps.logger.warn('reconciling external provider history on open failed', {
      scope: 'open-at-rest-history-reconcile',
      sessionId: record.sessionId,
      error
    })
  }
}

/** Refreshes run after open returns; closing the chat or stopping the host cancels them. */
export function scheduleOpenStructuredAgentSessionAtRestHistory(
  context: () => Omit<RefreshOpenAtRestHistoryContext, 'isStarting' | 'signal'> & {
    sessions: Pick<StructuredAgentSessionConversations, 'observeConversationPublications'>
    runtimeState: NonNullable<RefreshOpenAtRestHistoryContext['runtimeState']> & {
      startFlights: { has: (id: string) => boolean }
    }
  }
) {
  const scheduler = createStructuredAgentSessionAtRestHistoryScheduler({
    logger: () => context().deps.logger,
    run: (sessionId, signal) => {
      const c = context()
      return refreshOpenStructuredAgentSessionAtRestHistory(
        { ...c, isStarting: (sid) => c.runtimeState.startFlights.has(sid), signal },
        sessionId
      )
    },
    watchClose: (sessionId, closed) =>
      context().sessions.observeConversationPublications(sessionId, {
        next: ({ kind }) => {
          if (kind !== 'detach' && kind !== 'end') {
            return
          }
          closed()
          const { deps } = context()
          const provider = deps.store.getConversation(sessionId)?.provider
          if (provider) {
            deps.agents?.registration(provider)?.adapter.forgetAtRestHistory?.(sessionId)
          }
        },
        error: () => {}
      })
  })
  const request = (sessionId: string): void => {
    const { deps, sessions } = context()
    const provider = deps.store.getConversation(sessionId)?.provider
    if (
      sessions.has(sessionId) &&
      provider &&
      deps.agents?.registration(provider)?.adapter.reconcileAtRestHistory
    ) {
      scheduler.request(sessionId)
    }
  }
  const activeViewers = new Map<string, Set<symbol>>()
  const demand = (sessionId: string, token: symbol): void => {
    let tokens = activeViewers.get(sessionId)
    if (!tokens) {
      tokens = new Set()
      activeViewers.set(sessionId, tokens)
    }
    tokens.add(token)
    request(sessionId)
  }
  const release = (sessionId: string, token: symbol): void => {
    const tokens = activeViewers.get(sessionId)
    if (!tokens || !tokens.delete(token)) {
      return
    }
    if (tokens.size === 0) {
      activeViewers.delete(sessionId)
      scheduler.cancelPending(sessionId)
    }
  }
  return {
    /** Only a chat still open whose agent reconciles at rest takes a slot. */
    request,
    /** Wraps subscribe so shown=true refreshes at rest and removing a subscriber cancels only its demand. */
    subscribe: async (
      input: AgentSessionSubscribeInput,
      subscribe: (input: AgentSessionSubscribeInput) => Promise<() => void>
    ): Promise<() => void> => {
      const token = Symbol(input.id ?? input.sessionId)
      let active = true
      let ready = false
      let shownNow = input.liveTextViewer === undefined || input.liveTextShown === true
      const wrappedInput: AgentSessionSubscribeInput = input.onLiveTextShown
        ? {
            ...input,
            onLiveTextShown: (set) => {
              input.onLiveTextShown?.((shown) => {
                set(shown)
                if (!active) {
                  return
                }
                shownNow = shown
                if (!ready) {
                  return
                }
                if (shown) {
                  demand(input.sessionId, token)
                } else {
                  release(input.sessionId, token)
                }
              })
            }
          }
        : input
      let unsubscribe: () => void
      try {
        unsubscribe = await subscribe(wrappedInput)
      } catch (error) {
        active = false
        release(input.sessionId, token)
        throw error
      }
      ready = true
      if (active && shownNow) {
        demand(input.sessionId, token)
      }
      return () => {
        active = false
        release(input.sessionId, token)
        unsubscribe()
      }
    }
  }
}
