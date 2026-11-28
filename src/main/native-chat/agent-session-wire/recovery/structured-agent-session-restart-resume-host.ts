// Listing reserves nothing; actions reserve offers and settle them as completed or failed.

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
  type StructuredAgentSessionRestartAudience,
  type StructuredAgentSessionResumeCandidate
} from './structured-agent-session-restart-resume-set'
import {
  resumeStructuredAgentSessionsFromRestart,
  StructuredAgentSessionResumeAdmission
} from './structured-agent-session-restart-resume-runner'
import type { StructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-contract'
import type {
  StructuredAgentSessionContinuationHost,
  StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'
import {
  restartActionContinueOne,
  type RestartContinueOne
} from './structured-agent-session-restart-continue-one'
import { RestartContinuationSupersededError } from './structured-agent-session-continuation-verdict'
import { restartContinuationId } from './structured-agent-session-restart-continuation-envelope'
import { createRestartCustody } from './structured-agent-session-restart-custody'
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
  const capsule = deps.recoveryCapsule
  const admission = new StructuredAgentSessionResumeAdmission()
  /** Offered prompts of reserved chats, for a failure filed as soon as its outcome is known. */
  const enqueueRecoveryOperation = createStructuredAgentSessionRestartOperationQueue()

  const custody = createRestartCustody({
    ...(capsule ? { capsule } : {}),
    enqueue: enqueueRecoveryOperation,
    logger: deps.logger,
    now: surfaces.now,
    // The host's own clock, as reservations use: it is created as its process starts.
    startedAt: surfaces.now()
  })
  const witnesses = createStructuredAgentSessionRestartWitnesses({
    sessions,
    getRecord: deps.store.getConversation,
    childWork: surfaces.readChildWork,
    childWorkOpen: surfaces.childWorkOpen,
    ...(capsule ? { capsule } : {}),
    teardownId: randomUUID(),
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation,
    open: surfaces.revealSession
  })
  const withdrawal = createStructuredAgentSessionRestartOfferWithdrawal({
    sessions,
    ...(capsule ? { capsule } : {}),
    logger: deps.logger,
    now: surfaces.now,
    enqueue: enqueueRecoveryOperation
  })
  const newerOrca = createNewerOrcaChats(() => deps.journalDatabase.readOnly)
  const { derive, stillResumable } = createStructuredAgentSessionRestartCandidateReaders({
    sessions,
    getRecord: deps.store.getRecord,
    adapter: deps.adapter,
    logger: deps.logger,
    agents: deps.agents,
    movedOn: withdrawal.movedOn,
    savedByNewerOrca: newerOrca.has
  })
  const failures = createStructuredAgentSessionRestartFailureLedger({
    ...(capsule ? { capsule } : {}),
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
      ...(capsule ? { capsule } : {}),
      readFailed: failures.read,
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
    await custody.reclaim()
    await failures.flushUnwritten()
    const markers = await readMarkers()
    // Inspection alone must not withdraw the offer.
    const { candidates, superseded } = await derive(markers, 'may-be-held')
    retireSuperseded(superseded)
    return restartRowsFor(candidates, audience)
  }
  const listFailures = async (audience?: StructuredAgentSessionRestartAudience) => {
    await custody.reclaim()
    return restartRowsFor(await failures.list(), audience)
  }

  const continuationHost: StructuredAgentSessionContinuationHost = {
    ...surfaces,
    logger: deps.logger,
    sessions,
    conversationFence: (sessionId) =>
      deps.store.getRecord(sessionId)
        ? structuredAgentSessionConversationFence(deps.store, sessionId)
        : null,
    stillResumable
  }

  /** Reserve then continue under the shared host-wide startup limit. */
  const run = async (
    sessionIds: readonly string[] | undefined,
    owner: string,
    audience: StructuredAgentSessionRestartAudience | undefined,
    continueOne: RestartContinueOne,
    progress: ReturnType<typeof createRestartResumeProgress>,
    operationId: string,
    automatic: boolean,
    prompts: Map<string, string>,
    reported: ReadonlySet<string>
  ) => {
    await custody.reclaim()
    await failures.flushUnwritten()
    // Supersede captured witnesses; the mutation lane drains any publication already in flight.
    witnesses.clear(audience)
    const markers = await readActionMarkers(sessionIds, automatic)
    await revealMarkers(markers)
    const requested = new Set(sessionIds ?? markers.map((marker) => marker.sessionId))
    const derived = await derive(markers, 'may-be-held')
    retireSuperseded(derived.superseded)
    // The capsule applies the automatic age and rate limits when reserving.
    const eligible = restartRowsFor(derived.candidates, audience).filter((candidate) =>
      requested.has(candidate.sessionId)
    )
    progress.skipExcluded(sessionIds ?? [], eligible)
    if (eligible.length === 0) {
      return null
    }
    const eligibleIds = eligible.map((candidate) => candidate.sessionId)
    const actionAt = surfaces.now()
    // Keep offer identity beyond ledger expiry to distinguish rejected continuations.
    const continuationFor = (marker: AgentSessionResumeMarker) =>
      restartContinuationId(marker, operationId, actionAt)
    const reserved = await enqueueRecoveryOperation(
      async () => (await capsule?.beginResume(eligibleIds, operationId, actionAt, automatic)) ?? []
    )
    const markersBySession = new Map(reserved.map((marker) => [marker.sessionId, marker]))
    try {
      const candidates = (await derive(reserved, 'may-be-held')).candidates
      candidates.forEach((candidate) => prompts.set(candidate.sessionId, candidate.latestPrompt))
      progress.reserved(eligibleIds, candidates)
      const outcomes = await resumeStructuredAgentSessionsFromRestart(
        {
          admission,
          onPhase: progress.set,
          onRefused: (sessionId) => progress.set(sessionId, 'refused'),
          consumeMarker: async (sessionId) => {
            const marker = markersBySession.get(sessionId)
            if (marker && !(await stillResumable(marker))) {
              throw new RestartContinuationSupersededError()
            }
            return marker !== undefined
          },
          resume: async (sessionId) => {
            const marker = markersBySession.get(sessionId)
            if (marker) {
              await continueOne(marker, continuationFor(marker), operationId)
            }
          }
        },
        candidates,
        owner
      )
      return { outcomes, candidates, markers: markersBySession }
    } catch (error) {
      await failures.settle(operationId, [], {
        candidates: [],
        markers: markersBySession,
        reported
      })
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
    const operationId = randomUUID()
    const prompts = new Map<string, string>()
    const reported = new Set<string>()
    const releaseReservation = capsule?.holdResume(operationId)
    try {
      const continued: StructuredAgentSessionContinuationOutcome[] = []
      const verdicts: Promise<void>[] = []
      const automatic = options?.automatic === true
      // Hold startup slots through handover/start failure, awaiting provider answers separately.
      const continueOne = restartActionContinueOne({
        host: continuationHost,
        automatic,
        ...(automatic && surfaces.capStartCeiling
          ? { capStartCeiling: surfaces.capStartCeiling }
          : {}),
        settled: async (outcome, { operationId, marker }) => {
          reported.add(outcome.sessionId)
          continued.push(outcome)
          const latestPrompt = prompts.get(marker.sessionId)
          prompts.delete(marker.sessionId)
          const durable = failures.settleOne(operationId, outcome, { marker, latestPrompt })
          progress.verdict(outcome)
          await durable
        },
        verdicts
      })
      const action = await run(
        sessionIds,
        owner,
        audience,
        continueOne,
        progress,
        operationId,
        automatic,
        prompts,
        reported
      )
      await Promise.all(verdicts)
      const resumed = action?.outcomes ?? []
      if (action) {
        await failures.settle(operationId, resumed, {
          candidates: action.candidates,
          markers: action.markers,
          reported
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
      releaseReservation?.()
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
