// Listing reserves nothing; actions reserve offers and settle them as completed or failed.

import { randomUUID } from 'node:crypto'
import { createRestartResumeProgress } from './structured-agent-session-restart-resume-progress'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  createNewerOrcaChats,
  createStructuredAgentSessionRestartCandidateReaders
} from './structured-agent-session-restart-candidates'
import {
  continuationFailureOutcome,
  createStructuredAgentSessionRestartFailureLedger
} from './structured-agent-session-restart-failure-ledger'
import { createStructuredAgentSessionRestartOperationQueue } from './structured-agent-session-restart-operation-queue'
import { createStructuredAgentSessionRestartOfferRecords } from './structured-agent-session-restart-offer-records'
import {
  restartRowsFor,
  type StructuredAgentSessionRestartAudience,
  type StructuredAgentSessionResumeCandidate
} from './structured-agent-session-restart-resume-set'
import {
  resumeStructuredAgentSessionsFromRestart,
  StructuredAgentSessionResumeAdmission
} from './structured-agent-session-restart-resume-runner'
import type { StructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-contract'
import {
  continuationDeps,
  type StructuredAgentSessionContinuationHost,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'
import {
  restartContinueOne,
  type RestartContinueOne
} from './structured-agent-session-restart-continue-one'
import { restartContinuationId } from './structured-agent-session-restart-continuation-envelope'
import { createInterruptedContinuation } from './structured-agent-session-interrupted-continuation'
import {
  createStructuredAgentSessionRestartOfferWithdrawal,
  type StructuredAgentSessionRestartOfferSession
} from './structured-agent-session-restart-offer-withdrawal'
import type { StructuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'
import { createStructuredAgentSessionRestartWitnesses } from './structured-agent-session-restart-witnesses'
import {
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
    'store' | 'adapter' | 'recoveryCapsule' | 'logger' | 'agents' | 'journalDatabase'
  >,
  sessions: ReadonlyMap<string, LiveSession>,
  surfaces: StructuredAgentSessionRestartResumeSurfaces
): StructuredAgentSessionRestartResume {
  const admission = new StructuredAgentSessionResumeAdmission()
  let reclaimed: Promise<void> | undefined
  const enqueueRecoveryOperation = createStructuredAgentSessionRestartOperationQueue()

  const witnesses = createStructuredAgentSessionRestartWitnesses({
    sessions,
    getRecord: deps.store.getConversation,
    childWork: surfaces.readChildWork,
    childWorkOpen: surfaces.childWorkOpen,
    ...(deps.recoveryCapsule ? { capsule: deps.recoveryCapsule } : {}),
    teardownId: randomUUID(),
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation,
    open: surfaces.revealSession
  })
  const withdrawal = createStructuredAgentSessionRestartOfferWithdrawal({
    sessions,
    ...(deps.recoveryCapsule ? { capsule: deps.recoveryCapsule } : {}),
    logger: deps.logger,
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation
  })
  const newerOrca = createNewerOrcaChats(() => deps.journalDatabase.readOnly)
  const { derive, deriveAtSend } = createStructuredAgentSessionRestartCandidateReaders({
    sessions,
    getRecord: deps.store.getRecord,
    adapter: deps.adapter,
    agents: deps.agents,
    movedOn: withdrawal.movedOn,
    savedByNewerOrca: newerOrca.has
  })
  const failures = createStructuredAgentSessionRestartFailureLedger({
    ...(deps.recoveryCapsule ? { capsule: deps.recoveryCapsule } : {}),
    getRecord: deps.store.getConversation,
    retryable: async (marker) => (await derive([marker], 'may-be-held')).candidates.length === 1,
    deliveredSince: withdrawal.deliveredSince,
    savedByNewerOrca: newerOrca.has,
    logger: deps.logger,
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation
  })

  const { readMarkers, readActionMarkers, revealMarkers, revealEvery, retireSuperseded } =
    createStructuredAgentSessionRestartOfferRecords({
      ...(deps.recoveryCapsule ? { capsule: deps.recoveryCapsule } : {}),
      readFailedMarkers: async () => (await failures.read()).map((failure) => failure.marker),
      hasSession: (sessionId) => sessions.has(sessionId),
      reveal: async (sessionId) => {
        newerOrca.note(sessionId, await surfaces.revealSession(sessionId).catch(() => null))
      },
      logger: deps.logger,
      now: surfaces.now,
      enqueue: enqueueRecoveryOperation
    })

  const list = async (
    audience?: StructuredAgentSessionRestartAudience
  ): Promise<StructuredAgentSessionResumeCandidate[]> => {
    const markers = await readMarkers()
    // Inspection alone must not withdraw the offer.
    const { candidates, superseded } = await derive(markers, 'may-be-held')
    retireSuperseded(superseded)
    return restartRowsFor(candidates, audience)
  }
  const listFailures = async (audience?: StructuredAgentSessionRestartAudience) =>
    restartRowsFor(await failures.list(), audience)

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
    continueOne: RestartContinueOne,
    progress: ReturnType<typeof createRestartResumeProgress>,
    automatic = false,
    recordedSince = Number.NEGATIVE_INFINITY
  ) => {
    // Every reservation already in the file is a gone run's: offer it again before anything is
    // read, so a pass whose only offers were left reserved still finds them. Retried if it fails.
    reclaimed ??= enqueueRecoveryOperation(async () => {
      await deps.recoveryCapsule?.reclaimResumes(surfaces.now())
    }).catch(() => {
      reclaimed = undefined
      deps.logger.warn('reclaiming restart reservations failed', { scope: 'restart-offer-reclaim' })
    })
    await reclaimed
    // Supersede captured witnesses; the mutation lane drains any publication already in flight.
    witnesses.clear(audience)
    const markers = await readActionMarkers(sessionIds, automatic)
    await revealMarkers(markers)
    const requested = new Set(sessionIds ?? markers.map((marker) => marker.sessionId))
    const derived = await derive(markers, 'may-be-held')
    retireSuperseded(derived.superseded)
    // An automatic action's age rule needs the ledger, so the capsule applies it when reserving.
    const eligible = restartRowsFor(derived.candidates, audience).filter((candidate) =>
      requested.has(candidate.sessionId)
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
          deps.recoveryCapsule?.beginResume(
            eligibleIds,
            operationId,
            actionAt,
            automatic ? { recordedSince } : false
          ) ?? Promise.resolve([])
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

  const continueAfterRestart: StructuredAgentSessionRestartResume['continueAfterRestart'] = async (
    sessionIds,
    owner,
    audience,
    options
  ) => {
    const progress = createRestartResumeProgress(sessions, surfaces.publishStatus, options)
    try {
      const continued: StructuredAgentSessionContinuationOutcome[] = []
      const verdicts: Promise<void>[] = []
      const automatic = options?.automatic === true
      // Hold startup slots through handover/start failure, awaiting provider answers separately.
      const continueOne = restartContinueOne({
        deps: (marker) =>
          continuationDeps(continuationHost, () => continuationHost.stillResumable(marker)),
        ...(automatic && surfaces.capStartCeiling
          ? { capStartCeiling: surfaces.capStartCeiling }
          : {}),
        settled: (outcome) => {
          continued.push(outcome)
          progress.verdict(outcome)
        },
        verdicts
      })
      const action = await run(
        sessionIds,
        owner,
        audience,
        continueOne,
        progress,
        automatic,
        options?.recordedSince
      )
      await Promise.all(verdicts)
      const resumed = action?.outcomes ?? []
      if (action) {
        await failures.settle(action.operationId, resumed, {
          candidates: action.candidates,
          markers: action.markers,
          failureAfterResume: (sessionId) => {
            const outcome = continued.find((entry) => entry.sessionId === sessionId)
            return outcome ? continuationFailureOutcome(outcome.outcome) : null
          },
          failureReason: (sessionId) => {
            const outcome = continued.find((entry) => entry.sessionId === sessionId)
            return outcome?.reason ?? outcome?.outcome ?? 'agent_session_continuation_unknown'
          }
        })
      }
      continued.push(...unstartedRestartRefusals(resumed, continued))
      return {
        resumed,
        continued,
        ...(progress.skipped.length > 0 ? { skipped: progress.skipped } : {}),
        ...(await remainingRestartRows(
          () => list(audience),
          () => listFailures(audience),
          deps.logger
        ))
      }
    } finally {
      progress.clear()
    }
  }

  const dismissals = createRestartOfferDismissals()

  return {
    adoptCrashCuts: witnesses.recordCrashCuts,
    ...witnesses.cuts,
    beginTeardown: witnesses.begin,
    captureBeforeStop: witnesses.beforeStop,
    confirmStopped: witnesses.stopped,
    recordMarkers: witnesses.record,
    list,
    listFailures,
    // Block old witnesses after dismissal; later captures are fresh interruptions.
    // Reveal before dismiss-all so newer/unlisted chats remain preserved.
    dismiss: dismissals.dismissing(failures.dismiss, async (clearAudience) => {
      witnesses.clear(clearAudience)
      await revealEvery()
    }),
    onDismissed: dismissals.onDismissed,
    continueAfterRestart,
    onAgentStarted: withdrawal.onAgentStarted,
    continueInterrupted: createInterruptedContinuation(continuationHost, readMarkers)
  }
}
