// Open conversations with queued sends always need delivery; opening also wakes leftover recovery.

import type { AccountMoveReader } from '../recovery/structured-agent-session-account-move-holds'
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
import type { StructuredAgentSessionStartClaim } from '../startup/structured-agent-session-agent-start'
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
  retireStructuredAgentSessionChildOnOtherAccount,
  retainedStructuredAgentSessionWork
} from './structured-agent-session-outgrown-retirement'
import { closeWhatTheUserClosed } from '../structured-agent-session-user-closed-sends'
import { recoverStructuredAgentSessionKeptOpen } from '../host/structured-agent-session-kept-at-open'
import { StructuredAgentSessionKeptOpens } from './structured-agent-session-kept-open-reconciler'
import type { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionStopEnding } from '../termination/structured-agent-session-host-stop-event'
import { settleStructuredAgentSessionLeftovers } from '../termination/structured-agent-session-leftover-settlement'
import { createStructuredAgentSessionRanRecorder } from '../options/structured-agent-session-ran-options'
import { createHostProviderSwitchHooks } from '../operations/structured-agent-session-provider-switch'
import {
  createStructuredAgentSessionAccountMove,
  type StructuredAgentSessionAccountTransitionRead
} from '../recovery/structured-agent-session-account-move'
import type { AccountMoveReader } from '../recovery/structured-agent-session-account-move-holds'
import { createHostDeliveryAfterCommit } from './structured-agent-session-delivery-after-commit'

export type StructuredAgentSessionConversationDelivery = {
  loop: StructuredAgentSessionDeliveryLoop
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
  /** The account move the running child defers. */
  accountTransition: StructuredAgentSessionAccountTransitionRead
  accountMoveSettled: (sessionId: string, reader?: AccountMoveReader) => null
  accountMoveHeld: (sessionId: string) => boolean
  accountMoveEvidence: (sessionId: string) => boolean
  accountMovePasses: (sessionId: string, clientMessageId: string) => void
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
  startProviderChild: (
    sessionId: string,
    startedFor: string
  ) => Promise<StructuredAgentSessionStartClaim>
  readiness: (
    sessionId: string,
    child: StructuredAgentSessionProviderChildIdentity
  ) => StructuredAgentSessionStartReadiness | null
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
}): StructuredAgentSessionConversationDelivery {
  const { deps, sessions, runtimeState } = input
  const { acquireAborts, deliveryOrder, startFlights, reconcileLeases } = runtimeState
  const { launchTools } = deps
  const workHost = { store: deps.store, sessions }
  const workSources = {
    deps,
    sessions,
    readChildWork: input.clientDelivery.readChildWork,
    childWorkOpen: input.clientDelivery.childWorkOpen
  }
  const retainedWork = (sessionId: string, continuingId?: string) =>
    retainedStructuredAgentSessionWork(workSources, sessionId, continuingId)
  const owesWork = async (sessionId: string, id: string): Promise<boolean> =>
    sessions.has(sessionId) &&
    (await structuredAgentSessionChildOwesWork(retainedWork(sessionId, id)))
  const toolsRefreshDue = launchToolsRefreshDue(launchTools, owesWork, (id, outdated, owes) =>
    deps.adapter.keptLaunchOutgrown?.(id, outdated, owes)
  )
  const retireOutgrownChild = createStructuredAgentSessionOutgrownRetirement({
    deps,
    sessions,
    retainedWork,
    readStopping: input.clientDelivery.readStopping,
    // Retire at rest; the next start refreshes login and permission mode.
    stopOutgrownAgent: (sessionId, onlyIf) =>
      input.stopAgent(sessionId, { cause: 'evict', resting: true, ...(onlyIf ? { onlyIf } : {}) })
  })
  const { commitPendingProviderSwitch, clearProviderHandoff } = createHostProviderSwitchHooks({
    ...input,
    startFlights,
    reconcileLeases,
    openConversation: (id) =>
      openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, id)
  })
  const outgrown = createStructuredAgentSessionAccountMove({
    deps,
    sessions,
    retainedWork,
    readStopping: input.clientDelivery.readStopping,
    wake: (id) => {
      input.clientDelivery.publishStatusAndSettlement(id)
      void loop.wake(id)
    }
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
    holdForAccountMove: outgrown.holdBeforeHandover,
    commitPendingProviderSwitch: (sessionId) =>
      commitPendingProviderSwitch(sessionId, { reconcile: true }),
    clearProviderHandoff,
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
      if (session) {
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
    recordRanOptions: (sessionId, fence) =>
      createStructuredAgentSessionRanRecorder(
        { deps, sessions, now: () => deps.now?.() ?? Date.now() },
        sessionId,
        fence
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
    input.clientDelivery.publishRestored(sessionId)
    keptOpens.adopted(sessionId, session)
    await settleInterruptedStructuredAgentSessionCommands(deps, sessionId, session)
    const switched = await commitPendingProviderSwitch(sessionId, { reconcile: true })
    input.clientDelivery.publishRestored(sessionId)
    if (
      !switched &&
      (await session.journal.reads.input({ kind: 'recoverable-submissions' })).submissions.some(
        isQueuedAgentJournalSubmission
      )
    ) {
      loop.wake(sessionId)
    }
  }
  const afterCommit = createHostDeliveryAfterCommit({
    deps,
    sessions,
    serialize: input.serialize,
    deliveryOrder,
    commitPendingProviderSwitch: (sessionId) =>
      commitPendingProviderSwitch(sessionId, { reconcile: true }),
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
    closed: (sessionId) => {
      keptOpens.closed(sessionId)
      outgrown.closed(sessionId)
    },
    accountTransition: outgrown.accountTransition,
    accountMoveSettled: outgrown.accountMoveSettled,
    accountMoveHeld: outgrown.accountMoveHeld,
    accountMoveEvidence: outgrown.accountMoveEvidence,
    accountMovePasses: outgrown.accountMovePasses,
    afterCommit,
    afterSettleEdge: (sessionId, journal) => {
      outgrown.accountMoveEvidence(sessionId)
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
      loop.dispose()
      outgrown.dispose()
      stopResettling()
      keptOpens.dispose()
    },
    open: (sessionId, options) =>
      openStructuredAgentSessionConversation({ deps, sessions, adoptOpened }, sessionId, options)
  }
}
