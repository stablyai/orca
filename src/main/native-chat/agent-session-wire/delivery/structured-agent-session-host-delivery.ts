// Open conversations with queued sends always need delivery; opening also wakes leftover recovery.

import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { syncStructuredSessionLocationFromStore } from '../host/structured-agent-session-host-tabs'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { holdClosedStructuredAgentSessionSends } from '../termination/structured-agent-session-host-lifetime'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import {
  openStructuredAgentSessionConversation,
  resettleOpenStructuredAgentSessionConversation,
  settleGoneStructuredAgentSessionGeneration,
  type OpenedStructuredAgentSessionConversation,
  type StructuredAgentSessionConversationOpenOptions
} from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionDeliveryOrder } from './structured-agent-session-delivery-order'
import { StructuredAgentSessionDeliveryLoop } from './structured-agent-session-delivery-loop'

import {
  launchToolsRefreshDue,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { StructuredAgentSessionStartReadiness } from '../startup/structured-agent-session-start-readiness'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { readStructuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import { settleInterruptedStructuredAgentSessionCommands } from '../rewind/structured-rewind-recovery'
import { structuredAgentSessionChildOwesWork } from '../recovery/structured-agent-session-outgrown-child'
import { structuredAgentSessionImmediatePermission } from '../options/structured-agent-session-launch-permission'
import {
  createStructuredAgentSessionOutgrownRetirement,
  retainedStructuredAgentSessionWork,
  liveAccountPolicy,
  structuredAgentSessionChildOnOtherAccount as otherAccount
} from './structured-agent-session-outgrown-retirement'
import { createPendingOffAccountRetirements } from './structured-agent-session-pending-off-account'
import { createPendingSessionReloads } from './structured-agent-session-pending-reload'
import { closeWhatTheUserClosed } from '../structured-agent-session-user-closed-sends'
import { recoverStructuredAgentSessionKeptOpen } from '../host/structured-agent-session-kept-at-open'
import { StructuredAgentSessionKeptOpens } from './structured-agent-session-kept-open-reconciler'
import type { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionStopEnding } from '../termination/structured-agent-session-host-stop-event'
import { settleStructuredAgentSessionLeftovers } from '../termination/structured-agent-session-leftover-settlement'
import { createStructuredAgentSessionRanRecorder } from '../options/structured-agent-session-ran-options'
import { createHostProviderSwitchHooks } from '../operations/structured-agent-session-provider-switch-commit'
import { createHostSwitchHandoverHooks } from '../operations/structured-agent-session-queued-target-commit'
import { createHostDeliveryAfterCommit } from './structured-agent-session-delivery-after-commit'
import { createStructuredAgentSessionPendingGoneRunRepairs } from './structured-agent-session-pending-gone-run-repair'

export type StructuredAgentSessionConversationDelivery = ReturnType<
  typeof createStructuredAgentSessionConversationDelivery
>

export function createStructuredAgentSessionConversationDelivery(input: {
  deps: StructuredAgentSessionHostDeps
  runtimeState: {
    acquireAborts: Pick<StructuredAgentSessionAcquireAborts, 'begin' | 'has'>
    deliveryOrder: StructuredAgentSessionDeliveryOrder
    startFlights: StructuredAgentSessionDeliveryLoopDeps['startFlights']
    reconcileLeases?: (sessionId?: string) => Promise<unknown>
  }
  sessions: Map<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  trackStart: <T>(start: Promise<T>) => Promise<T>
  startProviderChild: StructuredAgentSessionDeliveryLoopDeps['startProviderChild']
  readiness: (
    sessionId: string,
    child: StructuredAgentSessionProviderChildIdentity
  ) => StructuredAgentSessionStartReadiness | null
  /** Stops a chat's child as its lifetime does, for one the chat outgrew (a new login, account or
   *  permission mode) or one a permission change replaces. */
  stopAgent: (sessionId: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  reattachKept: ConstructorParameters<typeof StructuredAgentSessionKeptOpens>[0]['reattachKept']
  clientDelivery: Pick<
    StructuredAgentSessionClientDelivery,
    | 'publishRestored'
    | 'readChildWork'
    | 'childWorkOpen'
    | 'readStopping'
    | 'publishStatus'
    | 'publishStatusAndSettlement'
    | 'publishGenerationEnded'
    | 'handoverBegan'
    | 'subscribers'
  >
  captureTurnBaseline?: StructuredAgentSessionDeliveryLoopDeps['captureTurnBaseline']
}) {
  const { deps, sessions, runtimeState } = input
  const { acquireAborts, deliveryOrder, startFlights, reconcileLeases } = runtimeState
  const workHost = { store: deps.store, sessions }
  const workSources = {
    deps,
    sessions,
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen
  }
  const retainedWork = (id: string, continuingId?: string) =>
    retainedStructuredAgentSessionWork(workSources, id, continuingId)
  const owesWork = async (id: string, cId: string) =>
    sessions.has(id) && (await structuredAgentSessionChildOwesWork(retainedWork(id, cId)))
  const toolsRefreshDue = launchToolsRefreshDue(deps.launchTools, owesWork, (id, outdated, owes) =>
    deps.adapter.keptLaunchOutgrown?.(id, outdated, owes)
  )
  const pendingReload = createPendingSessionReloads({
    sessions,
    serialize: input.serialize,
    delivering: (id) => loop.isRunning(id),
    startingFlight: (id) => startFlights.has(id) || acquireAborts.has(id),
    readStopping: input.clientDelivery.readStopping,
    retainedWork: (id) => retainedWork(id),
    keptLaunchOutgrown: (id, owes) => deps.adapter.keptLaunchOutgrown?.(id, true, owes),
    stopReloadAgent: (id, onlyIf) => {
      deps.store.requireWritableRecord(id)
      return input.stopAgent(id, {
        cause: 'evict',
        evictedBy: 'bot-reload',
        resting: true,
        onlyIf
      })
    },
    isDisposed: () => loop.isDisposed,
    logger: deps.logger
  })
  const retireOutgrownChild = createStructuredAgentSessionOutgrownRetirement({
    deps,
    sessions,
    retainedWork,
    readStopping: input.clientDelivery.readStopping,
    reloadRequested: (id) => {
      const child = sessions.get(id)?.child
      return Boolean(child && pendingReload.isPendingForChild(id, child))
    },
    stopOutgrownAgent: (id, onlyIf, onEvicted) =>
      input.stopAgent(id, {
        cause: 'evict',
        evictedBy: 'outgrown-agent',
        resting: true,
        onlyIf,
        onEvicted
      })
  })
  const openConversation = (id: string) =>
    openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, id)
  const pendingGoneRunRepairs = createStructuredAgentSessionPendingGoneRunRepairs(input)
  const switchDeps = { ...input, startFlights, reconcileLeases, openConversation }
  const { clearProviderHandoff } = createHostProviderSwitchHooks(switchDeps)
  const switchHooks = createHostSwitchHandoverHooks({
    ...switchDeps,
    wakeDelivery: (id) => void loop.wake(id)
  })
  const offAccount = createPendingOffAccountRetirements({
    sessions,
    serialize: input.serialize,
    delivering: (id) => loop.isRunning(id),
    startingFlight: (id) => startFlights.has(id) || acquireAborts.has(id),
    retire: retireOutgrownChild,
    isDisposed: () => loop.isDisposed,
    logger: deps.logger
  })
  let nextReplacementWaitVersion = 0
  const replacementWaitVersion = new Map<string, number>()
  const replacementWaiters = new Map<string, Set<() => void>>()
  const notifyReplacementWaiters = (sessionId: string): void => {
    replacementWaitVersion.set(sessionId, ++nextReplacementWaitVersion)
    const waiters = replacementWaiters.get(sessionId)
    if (!waiters) {
      return
    }
    replacementWaiters.delete(sessionId)
    for (const wake of waiters) {
      wake()
    }
  }
  const permissionReplacementWait = {
    version: (sessionId: string) => replacementWaitVersion.get(sessionId) ?? 0,
    wait: async (sessionId: string, sinceVersion: number, signal?: AbortSignal): Promise<void> => {
      if (
        !sessions.has(sessionId) ||
        (replacementWaitVersion.get(sessionId) ?? 0) !== sinceVersion
      ) {
        return
      }
      let resolveWait!: () => void
      const pending = new Promise<void>((resolve) => {
        resolveWait = resolve
      })
      let waiters = replacementWaiters.get(sessionId)
      if (!waiters) {
        waiters = new Set()
        replacementWaiters.set(sessionId, waiters)
      }
      waiters.add(resolveWait)
      try {
        await waitForPromiseWithSignal(pending, signal)
      } finally {
        const current = replacementWaiters.get(sessionId)
        current?.delete(resolveWait)
        if (current?.size === 0) {
          replacementWaiters.delete(sessionId)
        }
      }
    }
  }
  const loop = new StructuredAgentSessionDeliveryLoop({
    activityChanged: (id) => sessions.get(id)?.workChanged?.(),
    onWake: notifyReplacementWaiters,
    onParked: (id) => {
      offAccount.retryIfPending(id)
      pendingReload.retryIfPending(id)
    },
    sessions,
    adapter: deps.adapter,
    agents: deps.agents,
    serialize: input.serialize,
    trackStart: input.trackStart,
    startProviderChild: input.startProviderChild,
    stopPermissionTransitionChild: (id, evictedBy, next, onlyIf) => {
      const onEvicted =
        evictedBy === 'input-account' && !deps.adapter.launchAuthRetired?.(id)
          ? liveAccountPolicy(deps, id, sessions.get(id)?.child ?? null, next)?.accountReplaced
          : undefined
      return input.stopAgent(id, {
        cause: 'evict',
        evictedBy,
        onEvicted,
        ...(onlyIf ? { onlyIf } : {})
      })
    },
    permissionReplacementWait,
    retireOutgrownChild,
    childOnOtherAccount: (id, next) => otherAccount(deps, sessions, id, next),
    switchForSubmission: switchHooks.switchForSubmission,
    clearProviderHandoff,
    ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
    immediatePermission: (sessionId) => {
      const record = deps.store.getRecord(sessionId)
      return record ? structuredAgentSessionImmediatePermission(deps, record) : null
    },
    retainedWork: owesWork,
    launchToolsRefreshDue: toolsRefreshDue,
    launchStartupConfigRefreshDue: async (id, continuingId) => {
      const child = sessions.get(id)?.child
      if (!child || child.phase !== 'ready' || child.close) {
        return 'not-due'
      }
      const reloadPending = pendingReload.isPendingForChild(id, child)
      const configChanged =
        !reloadPending &&
        (await deps.launchStartupConfig?.changed(id, child).catch(() => false)) === true
      if (!reloadPending && !configChanged) {
        return 'not-due'
      }
      if (await owesWork(id, continuingId)) {
        return 'not-due'
      }
      const kept = await deps.adapter.keptLaunchOutgrown?.(id, true, () =>
        owesWork(id, continuingId)
      )
      if (kept === 'pending') {
        return 'pending'
      }
      return kept === false ? 'not-due' : 'due'
    },
    readiness: input.readiness,
    startFlights,
    deliveryOrder,
    conversationFence: (id) => structuredAgentSessionConversationFence(deps.store, id),
    closeWhatTheUserClosed: (sessionId) => closeWhatTheUserClosed(deps, sessions, sessionId),
    turnContext: deps.turnContext,
    ...(input.captureTurnBaseline ? { captureTurnBaseline: input.captureTurnBaseline } : {}),
    failureTextContext: async (id) =>
      readStructuredAgentSessionFailureWordsContext(
        deps.store.getConversation(id),
        sessions.get(id)?.journal
      ),
    logger: deps.logger,
    record: (id) => deps.store.getRecord(id),
    holdClosedInput: async (sessionId, id, fence, cause) => {
      const session = sessions.get(sessionId)
      if (
        session &&
        !(await holdClosedStructuredAgentSessionSends(
          deps,
          sessionId,
          session.journal,
          { mark: 'settled', unrun: { only: { clientMessageId: id, fence } } },
          cause
        ))
      ) {
        throw new Error('settling an unwritten closed input failed')
      }
    },
    settleLeftovers: async (sessionId, owner) => {
      const session = sessions.get(sessionId)
      if (!session) {
        return
      }
      const result = await settleStructuredAgentSessionLeftovers({
        store: deps.store,
        sessionId,
        journal: session.journal,
        ended: session.lastEndedChild,
        finalizingOwner: owner
      })
      if (!result.ok) {
        throw result.error
      }
    },
    currentWork: (sessionId) => hostStructuredAgentSessionCurrentWork(workHost, sessionId),
    readWork: (sessionId) => (operation) =>
      readHostStructuredAgentSessionWork(workHost, sessionId, operation),
    readChildWork: input.clientDelivery.readChildWork,
    workChanged: (sessionId) => input.clientDelivery.publishGenerationEnded(sessionId),
    handoverBegan: input.clientDelivery.handoverBegan,
    childWorkOpen: input.clientDelivery.childWorkOpen,
    stopping: input.clientDelivery.readStopping,
    now: () => deps.now?.() ?? Date.now(),
    acquireAborts,
    recordRanOptions: (sessionId, fence, submission) =>
      createStructuredAgentSessionRanRecorder(
        { deps, sessions, now: () => deps.now?.() ?? Date.now() },
        sessionId,
        fence,
        submission,
        deps.bindWorkerRuntime?.(sessionId)
      )
  })
  const keptOpens = new StructuredAgentSessionKeptOpens({
    ...input,
    record: (id) => deps.store.getConversation(id) ?? null,
    fence: (id) => deps.store.getConversation(id)?.currentFence,
    settle: async (id, open, fence, openedSince) => {
      const p = await settleGoneStructuredAgentSessionGeneration(deps, id, open)
      pendingGoneRunRepairs.track(id, p)
      await recoverStructuredAgentSessionKeptOpen(open.journal, fence, openedSince)
    },
    logger: deps.logger
  })
  const adoptOpened = async (
    sessionId: string,
    { session, pendingGoneRunRepair }: OpenedStructuredAgentSessionConversation
  ): Promise<void> => {
    sessions.set(sessionId, session)
    syncStructuredSessionLocationFromStore(deps.store, sessionId, session)
    input.clientDelivery.publishRestored(sessionId)
    if (session.journal.locked) {
      return
    }
    keptOpens.adopted(sessionId, session)
    pendingGoneRunRepairs.track(sessionId, pendingGoneRunRepair)
    await settleInterruptedStructuredAgentSessionCommands(deps, sessionId, session)
    input.clientDelivery.publishRestored(sessionId)
    const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
    pendingGoneRunRepairs.onCommit(sessionId, session.journal)
    if (submissions.some(isQueuedAgentJournalSubmission)) {
      pendingGoneRunRepairs.cancel(sessionId)
      loop.wake(sessionId)
    } else {
      offAccount.retryIfPending(sessionId)
      pendingReload.retryIfPending(sessionId)
    }
  }
  const commitWakes = createHostDeliveryAfterCommit({
    deps,
    sessions,
    serialize: input.serialize,
    deliveryOrder,
    loop
  })
  // Queue death-proof revisions without awaiting: the writer may already hold session serialization.
  const stopResettling = deps.store.onDeathEvidence((sessionId) => {
    const session = sessions.get(sessionId)
    // User-close retires its handle; the next open can derive proof.
    if (session && session.child?.close?.cause !== 'user-close') {
      void input
        .trackStart(
          input.serialize(sessionId, () =>
            resettleOpenStructuredAgentSessionConversation(deps, sessionId, sessions.get(sessionId))
          )
        )
        .catch((error: unknown) =>
          deps.logger.warn('resettling an open chat after its owner died failed', {
            scope: 'death-evidence-resettle',
            sessionId,
            error
          })
        )
    }
  })
  return {
    loop,
    pendingGoneRunRepairs,
    closed: (sessionId: string) => {
      notifyReplacementWaiters(sessionId)
      replacementWaitVersion.delete(sessionId)
      switchHooks.clearSession(sessionId)
      keptOpens.closed(sessionId)
      offAccount.clear(sessionId)
      pendingReload.clear(sessionId)
    },
    notifyWorkCleared: (sessionId: string) => {
      notifyReplacementWaiters(sessionId)
      const journal = sessions.get(sessionId)?.journal
      if (journal) {
        commitWakes.afterCommit(sessionId, journal)
      }
    },
    hasPendingWake: commitWakes.hasPendingWake,
    afterCommit: (sessionId: string, journal: AgentSessionJournal) => {
      notifyReplacementWaiters(sessionId)
      pendingGoneRunRepairs.onCommit(sessionId, journal)
      commitWakes.afterCommit(sessionId, journal)
      if (!loop.isRunning(sessionId)) {
        offAccount.retryIfPending(sessionId)
        pendingReload.retryIfPending(sessionId)
      }
    },
    afterSettleEdge: (sessionId: string, journal: AgentSessionJournal) => {
      notifyReplacementWaiters(sessionId)
      input.clientDelivery.publishStatusAndSettlement(sessionId)
      commitWakes.afterCommit(sessionId, journal)
      offAccount.retryIfPending(sessionId)
      pendingReload.retryIfPending(sessionId)
    },
    adoptOpened,
    keptOpens,
    offAccount: offAccount.attempt,
    hasPendingOffAccount: offAccount.hasPending,
    retryOffAccount: offAccount.retryIfPending,
    noteOffAccountCommit: offAccount.noteCommitWhileRetrying,
    reloadSession: pendingReload.reloadSession,
    hasPendingReload: pendingReload.hasPending,
    retryPendingReload: pendingReload.retryIfPending,
    dispose: () => {
      for (const sessionId of replacementWaiters.keys()) {
        notifyReplacementWaiters(sessionId)
      }
      ;[offAccount, pendingReload, switchHooks, loop, keptOpens, pendingGoneRunRepairs].forEach(
        (d) => d.dispose()
      )
      stopResettling()
    },
    open: (sessionId: string, options?: StructuredAgentSessionConversationOpenOptions) =>
      openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, sessionId, options)
  }
}
