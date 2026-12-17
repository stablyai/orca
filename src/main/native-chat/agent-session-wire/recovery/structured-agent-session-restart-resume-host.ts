// Listing reserves nothing; actions reserve offers and settle them as completed or failed.

import { createRestartStartRetries } from './structured-agent-session-restart-start-retry'
import { randomUUID } from 'node:crypto'
import { createRestartResumeProgress } from './structured-agent-session-restart-resume-progress'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  createNewerOrcaChats,
  createStructuredAgentSessionRestartCandidateReaders
} from './structured-agent-session-restart-candidates'
import { createStructuredAgentSessionRestartFailureLedger } from './structured-agent-session-restart-failure-ledger'
import { createStructuredAgentSessionRestartOperationQueue } from './structured-agent-session-restart-operation-queue'
import { createStructuredAgentSessionRestartOfferRecords } from './structured-agent-session-restart-offer-records'
import {
  restartRowsFor,
  type StructuredAgentSessionRestartAudience
} from './structured-agent-session-restart-resume-set'
import {
  resumeStructuredAgentSessionsFromRestart,
  StructuredAgentSessionResumeAdmission
} from './structured-agent-session-restart-resume-runner'
import type { StructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-contract'
import type { StructuredAgentSessionContinuationHost } from './structured-agent-session-restart-continuation'
import { restartContinuationId } from './structured-agent-session-restart-continuation-envelope'
import { createInterruptedContinuation } from './structured-agent-session-interrupted-continuation'
import {
  createStructuredAgentSessionRestartOfferWithdrawal,
  type StructuredAgentSessionRestartOfferSession
} from './structured-agent-session-restart-offer-withdrawal'
import type { StructuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'
import { createStructuredAgentSessionRestartWitnesses } from './structured-agent-session-restart-witnesses'
import {
  continuationFailuresBySession,
  remainingRestartRows,
  unstartedRestartRefusals
} from './structured-agent-session-restart-action-result'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { createRestartOfferDismissals } from './structured-agent-session-restart-dismissals'

type LiveSession = StructuredAgentSessionRestartOfferSession

export function createStructuredAgentSessionRestartResume(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    | 'store'
    | 'adapter'
    | 'recoveryCapsule'
    | 'logger'
    | 'agents'
    | 'journalDatabase'
    | 'launchAccountHome'
  >,
  sessions: ReadonlyMap<string, LiveSession>,
  surfaces: StructuredAgentSessionRestartResumeSurfaces
): StructuredAgentSessionRestartResume & {
  retryAccount: ReturnType<typeof createRestartStartRetries>['retryAccount']
  startRetryResult: (id: string) => Promise<boolean> | undefined
  cancelStartRetry: (id: string) => void
  dispose: () => void
  drain: () => Promise<void>
} {
  const admission = new StructuredAgentSessionResumeAdmission()
  const enqueueRecoveryOperation = createStructuredAgentSessionRestartOperationQueue()

  const recovery = {
    ...(deps.recoveryCapsule ? { capsule: deps.recoveryCapsule } : {}),
    logger: deps.logger,
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation
  }
  const witnesses = createStructuredAgentSessionRestartWitnesses({
    ...recovery,
    sessions,
    getRecord: deps.store.getConversation,
    childWork: surfaces.readChildWork,
    childWorkOpen: surfaces.childWorkOpen,
    teardownId: randomUUID(),
    open: surfaces.revealSession
  })
  const withdrawal = createStructuredAgentSessionRestartOfferWithdrawal({ ...recovery, sessions })
  const newerOrca = createNewerOrcaChats(() => deps.journalDatabase.readOnly)
  const isSessionClosed = (sessionId: string): boolean =>
    !deps.journalDatabase.readOnly && deps.store.isSessionExplicitlyClosed(sessionId)
  const { derive, deriveAtSend } = createStructuredAgentSessionRestartCandidateReaders({
    sessions,
    getRecord: deps.store.getRecord,
    adapter: deps.adapter,
    agents: deps.agents,
    movedOn: withdrawal.movedOn,
    savedByNewerOrca: newerOrca.has,
    isSessionClosed
  })
  const failures = createStructuredAgentSessionRestartFailureLedger({
    ...recovery,
    getRecord: deps.store.getConversation,
    retryable: async (marker) => (await derive([marker], 'may-be-held')).candidates.length === 1,
    deliveredSince: withdrawal.deliveredSince,
    savedByNewerOrca: newerOrca.has
  })

  const { readMarkers, readActionMarkers, revealMarkers, revealEvery, retireSuperseded } =
    createStructuredAgentSessionRestartOfferRecords({
      ...recovery,
      readFailedMarkers: async () => (await failures.read()).map((failure) => failure.marker),
      hasSession: (sessionId) => sessions.has(sessionId),
      reveal: async (sessionId) => {
        newerOrca.note(sessionId, await surfaces.revealSession(sessionId).catch(() => null))
      }
    })

  const list: StructuredAgentSessionRestartResume['list'] = async (audience) => {
    const markers = await readMarkers()
    // Inspection alone must not withdraw the offer.
    const { candidates, superseded } = await derive(markers, 'may-be-held')
    retireSuperseded(superseded)
    return restartRowsFor(candidates, audience)
  }
  const listFailures = async (audience?: StructuredAgentSessionRestartAudience) =>
    restartRowsFor(await failures.list(), audience).filter((row) => !isSessionClosed(row.sessionId))

  const continuationHost: StructuredAgentSessionContinuationHost = {
    ...surfaces,
    logger: deps.logger,
    sessions,
    conversationFence: (sessionId) =>
      deps.store.getRecord(sessionId)
        ? structuredAgentSessionConversationFence(deps.store, sessionId)
        : null,
    stillResumable: async (marker) =>
      (await deriveAtSend([marker], 'may-be-held')).candidates.length === 1
  }

  /** Reserve then continue under the shared host-wide startup limit. */
  const run = async (
    sessionIds: readonly string[] | undefined,
    owner: string,
    audience: StructuredAgentSessionRestartAudience | undefined,
    continueOne: (marker: AgentSessionResumeMarker, continuationId: string) => Promise<void>,
    progress: ReturnType<typeof createRestartResumeProgress>,
    automatic = false,
    recordedSince = Number.NEGATIVE_INFINITY,
    takenOver?: readonly string[]
  ) => {
    // Supersede captured witnesses; the mutation lane drains any publication already in flight.
    witnesses.clear(audience)
    // Skip proven-closed chats before opening unloaded journals; leave markers intact on disk.
    const markers = (await readActionMarkers(sessionIds ?? takenOver)).filter(
      (marker) => !isSessionClosed(marker.sessionId)
    )
    await revealMarkers(markers)
    const requested = new Set(sessionIds ?? markers.map((marker) => marker.sessionId))
    const derived = await derive(markers, 'may-be-held')
    retireSuperseded(derived.superseded)
    const eligible = restartRowsFor(derived.candidates, audience).filter(
      (candidate) => requested.has(candidate.sessionId) && candidate.recordedAt >= recordedSince
    )
    progress.skipExcluded(sessionIds ?? [], eligible)
    if (eligible.length === 0) {
      return null
    }
    const eligibleIds = eligible.map((candidate) => candidate.sessionId)
    const operationId = randomUUID()
    const actionAt = surfaces.now()
    // Keep offer identity beyond ledger expiry to distinguish rejected continuations.
    const continuationFor = (marker: AgentSessionResumeMarker) =>
      restartContinuationId(marker, operationId, actionAt)
    const reserved =
      (await enqueueRecoveryOperation(
        () =>
          deps.recoveryCapsule?.beginResume(eligibleIds, operationId, actionAt, automatic) ??
          Promise.resolve([])
      )) ?? []
    const markersBySession = new Map(reserved.map((marker) => [marker.sessionId, marker]))
    const candidates = (await derive(reserved, 'may-be-held')).candidates
    // Only eligible chats were reserved, so these rows are already this audience's.
    progress.reserved(eligibleIds, candidates)
    try {
      const outcomes = await resumeStructuredAgentSessionsFromRestart(
        {
          admission,
          onPhase: progress.set,
          onRefused: (sessionId) => progress.set(sessionId, 'refused'),
          consumeMarker: async (sessionId) => {
            const marker = markersBySession.get(sessionId)
            return (
              marker !== undefined &&
              (await deriveAtSend([marker], 'may-be-held')).candidates.length === 1
            )
          },
          resume: async (sessionId) => {
            const marker = markersBySession.get(sessionId)
            if (marker) {
              await continueOne(marker, continuationFor(marker))
            }
          }
        },
        candidates,
        owner
      )
      return { operationId, outcomes, candidates, markers: markersBySession }
    } catch (error) {
      if (deps.recoveryCapsule) {
        await enqueueRecoveryOperation(() =>
          deps.recoveryCapsule!.rollbackResume(operationId, surfaces.now())
        ).catch(() => {
          deps.logger.warn('rolling back a restart offer reservation failed', {
            scope: 'restart-offer-rollback',
            operationId
          })
        })
      }
      throw error
    }
  }

  const retries = createRestartStartRetries(
    (id) => (isSessionClosed(id) ? null : deps.store.getRecord(id)),
    (startRetry) =>
      continueAfterRestart([...startRetry.keys()], 'trusted-local:restart-start-retry', undefined, {
        startRetry
      }),
    deps.logger,
    deps.launchAccountHome
  )
  const continueAfterRestart: StructuredAgentSessionRestartResume['continueAfterRestart'] = async (
    sessionIds,
    owner,
    audience,
    options
  ) => {
    const progress = createRestartResumeProgress(sessions, surfaces.publishStatus, options)
    const wait = surfaces.answerWaitMs
    const batch = retries.batch(continuationHost, progress, options, sessionIds, audience, wait)
    const { continued, cancelled } = batch
    try {
      // Hold startup slots through handover/start failure, awaiting provider answers separately.
      await batch.released
      const action = await run(
        batch.requested,
        owner,
        audience,
        batch.start,
        progress,
        options?.automatic === true,
        options?.recordedSince,
        batch.takenOver
      )
      if (action && options?.startRetry) {
        await failures.release(action.operationId, options.startRetry, cancelled, progress.clear)
      }
      await batch.settleWithinDeadline()
      const resumed = action?.outcomes ?? []
      if (action) {
        // A withdrawn retry releases its reservation without spending the original failure.
        const filed = await failures.settle(
          action.operationId,
          resumed.filter(({ sessionId }) => !cancelled.has(sessionId)),
          {
            candidates: action.candidates,
            markers: action.markers,
            ...continuationFailuresBySession(continued)
          }
        )
        batch.schedule(filed)
      }
      continued.push(...unstartedRestartRefusals(resumed, continued))
      return {
        resumed,
        continued,
        ...(progress.skipped.length > 0 ? { skipped: progress.skipped } : {}),
        ...(!options?.startRetry &&
          (await remainingRestartRows(
            () => list(audience),
            () => listFailures(audience),
            deps.logger
          )))
      }
    } finally {
      await batch.finish()
      progress.clear()
    }
  }

  const dismissals = createRestartOfferDismissals()

  return {
    retryAccount: retries.retryAccount,
    startRetryResult: retries.result,
    cancelStartRetry: retries.stop,
    dispose: retries.dispose,
    drain: () => retries.drain().then(() => enqueueRecoveryOperation(async () => {})),
    adoptCrashCuts: witnesses.recordCrashCuts,
    passOverAutomatic: witnesses.passOverAutomatic,
    ...witnesses.cuts,
    beginTeardown: witnesses.begin,
    captureBeforeStop: witnesses.beforeStop,
    confirmStopped: witnesses.stopped,
    recordMarkers: witnesses.record,
    list,
    listFailures,
    // Block old witnesses after dismissal; later captures are fresh interruptions.
    // Reveal before dismiss-all so newer/unlisted chats remain preserved.
    dismiss: dismissals.dismissing(
      (ids, clear, audience) => retries.dismissing(failures.dismiss(ids, clear, audience)),
      async (clearAudience) => {
        witnesses.clear(clearAudience)
        await revealEvery()
      }
    ),
    onDismissed: dismissals.onDismissed,
    continueAfterRestart,
    onAgentStarted: (id) => {
      retries.started(id)
      withdrawal.onAgentStarted(id)
    },
    continueInterrupted: createInterruptedContinuation(continuationHost, readMarkers)
  }
}
