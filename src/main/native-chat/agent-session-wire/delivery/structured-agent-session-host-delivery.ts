// Open conversations with queued sends always need delivery; opening also wakes leftover recovery.

import { syncStructuredSessionLocationFromStore } from '../host/structured-agent-session-host-tabs'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { holdClosedStructuredAgentSessionSends } from '../termination/structured-agent-session-host-lifetime'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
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
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { readStructuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import { settleInterruptedStructuredAgentSessionCommands } from '../rewind/structured-rewind-recovery'
import { structuredAgentSessionChildOwesWork } from '../recovery/structured-agent-session-outgrown-child'
import { structuredAgentSessionImmediatePermission } from '../options/structured-agent-session-launch-permission'
import {
  createStructuredAgentSessionOutgrownRetirement,
  retireStructuredAgentSessionChildOnOtherAccount,
  retainedStructuredAgentSessionWork,
  structuredAgentSessionChildOnOtherAccount
} from './structured-agent-session-outgrown-retirement'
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
import { createAgentAccessRetirement } from './structured-agent-session-access-retirement'

export type StructuredAgentSessionConversationDelivery = {
  loop: StructuredAgentSessionDeliveryLoop
  accessCheck: Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess'>
  ingressChanged: (sessionId: string) => void
  providerWorkChanged: (sessionId: string) => void
  /** The chat closed: a run it waited on stops being asked about for it. */
  closed: (sessionId: string) => void
  open: (
    sessionId: string,
    options?: StructuredAgentSessionConversationOpenOptions
  ) => Promise<StructuredAgentSessionHostSession | null>
  /** Queue commit wakes under serialization so they cannot race a loop’s stopping decision. */
  afterCommit: (sessionId: string, journal: AgentSessionJournal) => void
  /** Settle edges affect status/steer holds without rows or renewed idle activity. */
  afterSettleEdge: (sessionId: string, journal: AgentSessionJournal) => void
  dispose: () => void
  /** After an account switch; see `retireStructuredAgentSessionChildOnOtherAccount`. */
  offAccount: (sessionId: string, committed: () => boolean) => Promise<void>
  adoptOpened: (
    sessionId: string,
    opened: OpenedStructuredAgentSessionConversation
  ) => Promise<void>
}

export function createStructuredAgentSessionConversationDelivery(input: {
  deps: StructuredAgentSessionHostDeps
  runtimeState: {
    acquireAborts: Pick<StructuredAgentSessionAcquireAborts, 'begin'>
    deliveryOrder: StructuredAgentSessionDeliveryOrder
    startFlights?: StructuredAgentSessionDeliveryLoopDeps['startFlights']
    reconcileLeases?: (sessionId?: string) => Promise<unknown>
  }
  sessions: Map<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  trackStart: <T>(start: Promise<T>) => Promise<T>
  startProviderChild: StructuredAgentSessionDeliveryLoopDeps['startProviderChild']
  readiness: StructuredAgentSessionDeliveryLoopDeps['readiness']
  /** Stops a chat's child as its lifetime does, for one the chat outgrew (a new login, account or
   *  permission mode) or one a permission change replaces. */
  stopAgent: (sessionId: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  clientDelivery: Pick<
    StructuredAgentSessionClientDelivery,
    | 'publishRestored'
    | 'readChildWork'
    | 'childWorkOpen'
    | 'readStopping'
    | 'publishStatus'
    | 'publishStatusAndSettlement'
    | 'publishGenerationEnded'
    | 'subscribers'
  >
  captureTurnBaseline?: StructuredAgentSessionDeliveryLoopDeps['captureTurnBaseline']
}): StructuredAgentSessionConversationDelivery {
  const { deps, sessions, runtimeState } = input
  const { acquireAborts, deliveryOrder, startFlights, reconcileLeases } = runtimeState
  const workHost = { store: deps.store, sessions }
  const workSources = {
    deps,
    sessions,
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen
  }
  const retainedWork = (sessionId: string, continuingId?: string, once?: true) =>
    retainedStructuredAgentSessionWork(workSources, sessionId, continuingId, once)
  const deniedAccess = createAgentAccessRetirement(input, (id) => retainedWork(id, undefined, true))
  const owesWork = async (sessionId: string, id: string): Promise<boolean> =>
    sessions.has(sessionId) &&
    (await structuredAgentSessionChildOwesWork(retainedWork(sessionId, id)))
  const toolsRefreshDue = launchToolsRefreshDue(deps.launchTools, owesWork, (id, outdated, owes) =>
    deps.adapter.keptLaunchOutgrown?.(id, outdated, owes)
  )
  const stopAgent = (sessionId: string, ending: Parameters<typeof input.stopAgent>[1]) =>
    input.stopAgent(sessionId, ending)
  const retireOutgrownChild = createStructuredAgentSessionOutgrownRetirement({
    deps,
    sessions,
    retainedWork,
    readStopping: input.clientDelivery.readStopping,
    stopOutgrownAgent: (sessionId, onlyIf) =>
      stopAgent(sessionId, { cause: 'evict', resting: true, ...(onlyIf ? { onlyIf } : {}) })
  })
  const openConversation = (id: string) =>
    openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, id)
  const switchDeps = { ...input, startFlights, reconcileLeases, openConversation }
  const { clearProviderHandoff } = createHostProviderSwitchHooks(switchDeps)
  const switchHooks = createHostSwitchHandoverHooks({
    ...switchDeps,
    wakeDelivery: (id) => void loop.wake(id)
  })
  const loop = new StructuredAgentSessionDeliveryLoop({
    activityChanged: (id) => sessions.get(id)?.workChanged?.(),
    sessions,
    adapter: deps.adapter,
    agents: deps.agents,
    serialize: input.serialize,
    trackStart: input.trackStart,
    startProviderChild: input.startProviderChild,
    stopPermissionTransitionChild: (sessionId) => input.stopAgent(sessionId, { cause: 'evict' }),
    retireOutgrownChild,
    childOnOtherAccount: (sessionId) =>
      structuredAgentSessionChildOnOtherAccount(deps, sessions, sessionId),
    ...deniedAccess.accessCheck,
    switchForSubmission: switchHooks.switchForSubmission,
    clearProviderHandoff,
    ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
    immediatePermission: (sessionId) => {
      const record = deps.store.getRecord(sessionId)
      return record ? structuredAgentSessionImmediatePermission(deps, record) : null
    },
    retainedWork: owesWork,
    ...(toolsRefreshDue ? { launchToolsRefreshDue: toolsRefreshDue } : {}),
    readiness: input.readiness,
    startFlights,
    deliveryOrder,
    conversationFence: (id) => structuredAgentSessionConversationFence(deps.store, id),
    closeWhatTheUserClosed: (sessionId) => closeWhatTheUserClosed(deps, sessions, sessionId),
    turnContext: deps.turnContext,
    ...(input.captureTurnBaseline ? { captureTurnBaseline: input.captureTurnBaseline } : {}),
    failureTextContext: async (sessionId) =>
      readStructuredAgentSessionFailureWordsContext(
        deps.store.getConversation(sessionId),
        sessions.get(sessionId)?.journal
      ),
    logger: deps.logger,
    record: (sessionId) => deps.store.getRecord(sessionId),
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
    childWorkOpen: input.clientDelivery.childWorkOpen,
    stopping: input.clientDelivery.readStopping,
    now: () => deps.now?.() ?? Date.now(),
    acquireAborts,
    recordRanOptions: (sessionId, fence, submission) =>
      createStructuredAgentSessionRanRecorder(
        { deps, sessions, now: () => deps.now?.() ?? Date.now() },
        sessionId,
        fence,
        submission
      )
  })
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: input.serialize,
    trackStart: input.trackStart,
    record: (id) => deps.store.getConversation(id) ?? null,
    fence: (id) => deps.store.getConversation(id)?.currentFence,
    settle: async (id, open, fence, openedSince) => {
      await settleGoneStructuredAgentSessionGeneration(deps, id, open)
      await recoverStructuredAgentSessionKeptOpen(open.journal, fence, openedSince)
    },
    logger: deps.logger
  })
  const adoptOpened = async (
    sessionId: string,
    { session }: OpenedStructuredAgentSessionConversation
  ): Promise<void> => {
    sessions.set(sessionId, session)
    syncStructuredSessionLocationFromStore(deps.store, sessionId, session)
    input.clientDelivery.publishRestored(sessionId)
    keptOpens.adopted(sessionId, session)
    await settleInterruptedStructuredAgentSessionCommands(deps, sessionId, session)
    input.clientDelivery.publishRestored(sessionId)
    const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
    if (submissions.some(isQueuedAgentJournalSubmission)) {
      loop.wake(sessionId)
    }
  }
  const afterCommit = createHostDeliveryAfterCommit({
    ...input,
    deliveryOrder,
    retireDeniedAccess: deniedAccess.settle,
    wakeLoop: (sessionId) => void loop.wake(sessionId)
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
    accessCheck: deniedAccess.accessCheck,
    ingressChanged: (sessionId) => deniedAccess.ingressChanged(sessionId, afterCommit),
    providerWorkChanged: (sessionId) => {
      // A provider can release the last held send without committing a journal row.
      input.clientDelivery.publishGenerationEnded(sessionId)
      deniedAccess.ingressChanged(sessionId, afterCommit)
    },
    closed: (sessionId) => {
      switchHooks.clearSession(sessionId)
      keptOpens.closed(sessionId)
    },
    afterCommit,
    afterSettleEdge: (sessionId, journal) => {
      input.clientDelivery.publishStatusAndSettlement(sessionId)
      afterCommit(sessionId, journal)
    },
    adoptOpened,
    offAccount: (sessionId, committed) =>
      retireStructuredAgentSessionChildOnOtherAccount(sessionId, {
        committed,
        sessions,
        serialize: input.serialize,
        delivering: (id) => loop.isRunning(id),
        retire: retireOutgrownChild
      }),
    dispose: () => {
      switchHooks.dispose()
      loop.dispose()
      stopResettling()
      keptOpens.dispose()
    },
    open: (sessionId, options) =>
      openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, sessionId, options)
  }
}
