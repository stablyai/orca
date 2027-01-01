// Listing reserves nothing; actions reserve offers and settle them as completed or failed.

import { continueAfterClaudeUpdate } from './structured-agent-session-claude-update'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
import { randomUUID } from 'node:crypto'
import { createRestartResumeProgress } from './structured-agent-session-restart-resume-progress'
import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionResumeMarker } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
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
import { createRestartVerdictTracker } from './structured-agent-session-restart-verdict-deadline'
import type { StructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-contract'
import {
  continuationDeps,
  RestartContinuationSupersededError,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'
import { readBackgroundStartHold } from '../../../runtime/agent-session/records/agent-session-background-start-hold'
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
    | 'ephemeralSession'
    | 'chatPaused'
    | 'resolveWorkspacePath'
  >,
  sessions: ReadonlyMap<string, LiveSession>,
  surfaces: StructuredAgentSessionRestartResumeSurfaces
): StructuredAgentSessionRestartResume {
  const admission = new StructuredAgentSessionResumeAdmission()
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
    recordedSince = Number.NEGATIVE_INFINITY
  ) => {
    // Supersede captured witnesses; the mutation lane drains any publication already in flight.
    witnesses.clear(audience)
    // Skip proven-closed chats before opening unloaded journals; leave markers intact on disk.
    const markers = (await readActionMarkers(sessionIds)).filter(
      (marker) => !isSessionClosed(marker.sessionId)
    )
    await revealMarkers(markers)
    const requested = new Set(sessionIds ?? markers.map((marker) => marker.sessionId))
    const derived = await derive(markers, 'may-be-held')
    retireSuperseded(derived.superseded)
    const resumable = restartRowsFor(derived.candidates, audience).filter(
      (candidate) =>
        requested.has(candidate.sessionId) &&
        candidate.recordedAt >= recordedSince &&
        // Look around and Tidy-up are background runs, not interrupted user requests.
        (!automatic ||
          !(deps.ephemeralSession?.(candidate.sessionId) || deps.chatPaused?.(candidate.sessionId)))
    )
    // An app start is no user action: a chat in a stopped distro keeps its offer for a click.
    const asleep = automatic
      ? await Promise.all(
          resumable.map(({ sessionId }) => readBackgroundStartHold(deps, sessionId, 'restart'))
        )
      : []
    const eligible = resumable.filter((_, index) => !asleep[index])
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

  const continueAfterRestart: StructuredAgentSessionRestartResume['continueAfterRestart'] = async (
    sessionIds,
    owner,
    audience,
    options
  ) => {
    const progress = createRestartResumeProgress(sessions, surfaces.publishStatus, options)
    const continued: StructuredAgentSessionContinuationOutcome[] = []
    const recordOutcome = (outcome: StructuredAgentSessionContinuationOutcome): void => {
      continued.push(outcome)
      progress.verdict(outcome)
    }
    const verdictTracker = createRestartVerdictTracker(recordOutcome, surfaces.answerWaitMs)
    try {
      // Hold startup slots through handover/start failure, awaiting provider answers separately.
      const action = await run(
        sessionIds,
        owner,
        audience,
        async (marker, continuationId) => {
          const cut =
            marker.work.kind === 'turn'
              ? await sessions
                  .get(marker.sessionId)
                  ?.journal.reads.namedTurn(marker.work.id)
                  .catch(() => null)
              : undefined
          const started = await startStructuredAgentSessionContinuation(
            continuationDeps(continuationHost, () => continuationHost.stillResumable(marker), {
              ...verdictTracker,
              restartTurnItemId: cut?.removed ? undefined : cut?.scope?.turnItemId
            }),
            marker.sessionId,
            marker,
            continuationId
          )
          if ('done' in started) {
            recordOutcome(started.done)
            const { outcome, reason, refusal } = started.done
            if (outcome === 'refused') {
              // Preserve refusal details beside the filed code.
              throw refusal
                ? new AgentSessionRefusalError(
                    agentSessionRefusalFromReference(refusal, refusal.code)
                  )
                : new Error(reason ?? 'agent_session_continuation_refused')
            }
            return
          }
          verdictTracker.track(marker.sessionId, started)
        },
        progress,
        options?.automatic === true,
        options?.recordedSince
      )
      await verdictTracker.settleWithinDeadline()
      const resumed = action?.outcomes ?? []
      if (action) {
        await failures.settle(action.operationId, resumed, {
          candidates: action.candidates,
          markers: action.markers,
          ...continuationFailuresBySession(continued)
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
      verdictTracker.abort()
      progress.clear()
    }
  }

  const dismissals = createRestartOfferDismissals()

  return {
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
    dismiss: dismissals.dismissing(failures.dismiss, async (clearAudience) => {
      witnesses.clear(clearAudience)
      await revealEvery()
    }),
    onDismissed: dismissals.onDismissed,
    continueAfterRestart,
    onAgentStarted: withdrawal.onAgentStarted,
    continueAfterClaudeUpdate: (id, update, retry) => {
      // No finish event tells of an update made outside Orca, which only a retry verifies.
      const verified = update.then((result) => {
        if (result.ok) {
          deps.adapter.noteCliUpdated?.(id)
        }
        return result
      })
      void verified.catch(() => {})
      return continueAfterClaudeUpdate(
        continuationHost,
        id,
        () =>
          isUsageLimitChatOpen(deps.store, id) &&
          deps.store.getRecord(id)?.provider === 'claude' &&
          !surfaces.childWorkOpen(id),
        verified,
        retry
      ).catch((error) => {
        if (!(error instanceof RestartContinuationSupersededError)) {
          deps.logger.warn('Claude update resume failed', { sessionId: id, scope: 'claude-update' })
        }
      })
    },
    continueInterrupted: createInterruptedContinuation(continuationHost, readMarkers)
  }
}
