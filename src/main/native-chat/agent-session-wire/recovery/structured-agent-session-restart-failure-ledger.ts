// Keep actionable failures after offers are spent; retire on independent startup, a later accepted message, successful retry or dismissal.

import type { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import {
  NO_RECOVERY_DISMISSAL,
  type AgentSessionResumeFailureInput,
  type AgentSessionResumeFailureRecord,
  type RecoveryDismissal
} from '../../../runtime/agent-session/records/agent-session-recovery-capsule-entries'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type {
  AgentSessionResumeFailureOutcome,
  AgentSessionResumeMarker
} from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  normalizeOptionalField,
  AGENT_MODEL_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'

import type {
  StructuredAgentSessionRestartAudience,
  StructuredAgentSessionResumeCandidate,
  StructuredAgentSessionResumeFailure
} from './structured-agent-session-restart-resume-set'
import {
  STRUCTURED_AGENT_SESSION_RESUME_NOT_ELIGIBLE,
  type StructuredAgentSessionResumeOutcome
} from './structured-agent-session-restart-resume-runner'
import {
  type StructuredAgentSessionContinuationOutcome,
  RESTART_CONTINUATION_SUPERSEDED
} from './structured-agent-session-restart-continuation'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

type FailureCapsule = Pick<
  AgentSessionRecoveryCapsule,
  'listFailed' | 'completeResume' | 'failResume' | 'rollbackResume' | 'dismiss' | 'clearAll'
>

export type StructuredAgentSessionRestartFailureLedger = {
  read: () => Promise<AgentSessionResumeFailureRecord[]>
  flushUnwritten: () => Promise<void>
  /** Saved failure rows a surface can show; retry eligibility is checked separately. */
  list: () => Promise<StructuredAgentSessionResumeFailure[]>
  /** File failures or complete reservations, then reopen only rows still owned by this action. */
  settle: (
    operationId: string,
    outcomes: readonly StructuredAgentSessionResumeOutcome[],
    action: {
      candidates: readonly StructuredAgentSessionResumeCandidate[]
      /** Retain marker message IDs for older readers. */
      markers: ReadonlyMap<string, AgentSessionResumeMarker>
      /** Continuation outcome decides failure; reattachment alone proves no delivery. */
      failureAfterResume: (sessionId: string) => AgentSessionResumeFailureOutcome | null
      failureReason: (sessionId: string) => string
    }
  ) => Promise<void>
  /** One chat's continuation outcome as soon as it is known, for this operation's own reservation:
   *  accepted completes the offer, anything else files a failure with its retry guidance. The
   *  action's final `settle` leaves rows settled here alone. */
  settleOne: (
    operationId: string,
    outcome: StructuredAgentSessionContinuationOutcome,
    offered: { latestPrompt?: string; marker?: AgentSessionResumeMarker }
  ) => Promise<void>
  /** Dismiss only visible agents/records; unnamed dismissal preserves newer chats and adds no fence. */
  dismiss: (
    sessionIds: readonly string[] | undefined,
    beforeClearAll: (audience?: StructuredAgentSessionRestartAudience) => void | Promise<void>,
    audience?: StructuredAgentSessionRestartAudience
  ) => Promise<RecoveryDismissal>
}

export function continuationFailureOutcome(
  outcome: StructuredAgentSessionContinuationOutcome['outcome']
): AgentSessionResumeFailureOutcome | null {
  return outcome === 'continued' ? null : outcome === 'refused' ? 'refused' : 'unconfirmed'
}

export function createStructuredAgentSessionRestartFailureLedger(deps: {
  capsule?: FailureCapsule
  getRecord: (sessionId: string) => AgentSessionConversationView | null
  retryable: (marker: AgentSessionResumeMarker) => boolean | Promise<boolean>
  /** A provider-accepted message since the restart, including its own late-settled continuation, spends the failure. */
  deliveredSince: (marker: AgentSessionResumeMarker) => Promise<boolean>
  /** Preserve newer-chat failures for compatible builds, hidden here. */
  savedByNewerOrca: (sessionId: string) => boolean
  logger: StructuredAgentSessionLogger
  now: () => number
  /** Share the capsule mutation lane with offer operations. */
  enqueue: <T>(operation: () => Promise<T>) => Promise<T>
}): StructuredAgentSessionRestartFailureLedger {
  const unwritten = new Map<string, Map<string, () => Promise<void>>>()

  const flushUnwritten = async (): Promise<void> => {
    if (unwritten.size === 0) {
      return
    }
    await deps.enqueue(async () => {
      for (const [operationId, writes] of unwritten) {
        for (const [sessionId, write] of writes) {
          try {
            await write()
            writes.delete(sessionId)
          } catch {
            // The next read can retry when storage is writable again.
          }
        }
        if (writes.size === 0) {
          unwritten.delete(operationId)
        }
      }
    })
  }

  const read = async (): Promise<AgentSessionResumeFailureRecord[]> => {
    try {
      return (await deps.capsule?.listFailed(deps.now())) ?? []
    } catch {
      // Advisory recovery failures must not block ordinary chat.
      deps.logger.warn('reading restart failures from the recovery capsule failed', {
        scope: 'recovery-capsule-read'
      })
      return []
    }
  }

  const toRow = async (
    failure: AgentSessionResumeFailureRecord
  ): Promise<StructuredAgentSessionResumeFailure[]> => {
    const record = deps.getRecord(failure.marker.sessionId)
    if (
      !record ||
      deps.savedByNewerOrca(failure.marker.sessionId) ||
      (await deps.deliveredSince(failure.marker))
    ) {
      return []
    }
    const model = normalizeOptionalField(record.options?.model, AGENT_MODEL_MAX_LENGTH)
    return [
      {
        sessionId: failure.marker.sessionId,
        workspaceId: record.location.workspaceId,
        agent: record.provider,
        work: failure.marker.work,
        trigger: failure.marker.trigger,
        recordedAt: failure.marker.recordedAt,
        latestPrompt: failure.latestPrompt,
        executionHostId: record.location.executionHostId,
        workspaceKind: record.location.workspaceKind,
        ...(model === undefined ? {} : { model }),
        failedAt: failure.failedAt,
        outcome: failure.outcome,
        reason: failure.reason,
        ...(failure.details ? { details: failure.details } : {}),
        retryable: await deps.retryable(failure.marker)
      }
    ]
  }

  const list = async (): Promise<StructuredAgentSessionResumeFailure[]> => {
    await flushUnwritten()
    const failures = await read()
    const rows: StructuredAgentSessionResumeFailure[] = []
    for (const failure of failures) {
      rows.push(...(await toRow(failure)))
    }
    return rows
  }

  const settle: StructuredAgentSessionRestartFailureLedger['settle'] = async (
    operationId,
    outcomes,
    action
  ) => {
    const capsule = deps.capsule
    if (!capsule) {
      return
    }
    const completed: string[] = []
    const failures: AgentSessionResumeFailureInput[] = []
    const promptBySession = new Map(
      action.candidates.map((candidate) => [candidate.sessionId, candidate.latestPrompt])
    )
    for (const outcome of outcomes) {
      const resumed = outcome.outcome === 'resumed'
      // Newer-chat refusal files nothing; rollback retains the offer for a compatible build.
      if (
        !resumed &&
        outcome.reason === 'agent_session_journal_unreadable' &&
        outcome.details?.reason === 'journalWrittenByNewerOrca'
      ) {
        continue
      }
      // Ineligible/superseded offers are spent without retryable failure.
      const failure = resumed
        ? action.failureAfterResume(outcome.sessionId)
        : outcome.reason === STRUCTURED_AGENT_SESSION_RESUME_NOT_ELIGIBLE ||
            outcome.reason === RESTART_CONTINUATION_SUPERSEDED
          ? null
          : 'refused'
      if (failure === null) {
        completed.push(outcome.sessionId)
        continue
      }
      failures.push({
        sessionId: outcome.sessionId,
        failedAt: deps.now(),
        outcome: failure,
        reason: resumed
          ? action.failureReason(outcome.sessionId)
          : (outcome.reason ?? 'agent_session_resume_refused'),
        ...(!resumed && outcome.details ? { details: outcome.details } : {}),
        latestPrompt: promptBySession.get(outcome.sessionId) ?? '',
        latestUserItemId: action.markers.get(outcome.sessionId)?.latestUserItemId ?? null
      })
    }
    await deps
      .enqueue(() => capsule.completeResume(operationId, completed, deps.now()))
      .catch(() => {
        deps.logger.warn('completing a restart offer failed', {
          scope: 'restart-offer-complete',
          operationId
        })
      })
    // File failure before rollback so it cannot reopen as an automatically rerunnable offer.
    await deps
      .enqueue(() => capsule.failResume(operationId, failures, deps.now()))
      .catch(() => {
        deps.logger.warn('recording a restart failure failed', {
          scope: 'restart-failure-record',
          operationId
        })
      })
    // Rollback reopens only still-owned rows, preserving already completed removals.
    await deps
      .enqueue(async () => {
        unwritten.delete(operationId)
        await capsule.rollbackResume(operationId, deps.now())
      })
      .catch(() => {
        deps.logger.warn('rolling back a restart offer failed', {
          scope: 'restart-offer-rollback',
          operationId
        })
      })
  }

  const settleOne: StructuredAgentSessionRestartFailureLedger['settleOne'] = async (
    operationId,
    outcome,
    offered
  ) => {
    const capsule = deps.capsule
    if (!capsule) {
      return
    }
    const failure = continuationFailureOutcome(outcome.outcome)
    const details = outcome.refusal?.details
    const failedAt = deps.now()
    const persist = () =>
      failure === null
        ? capsule.completeResume(operationId, [outcome.sessionId], deps.now())
        : capsule.failResume(
            operationId,
            [
              {
                sessionId: outcome.sessionId,
                failedAt,
                outcome: failure,
                reason: outcome.reason ?? outcome.outcome,
                ...(details ? { details } : {}),
                latestPrompt: offered.latestPrompt ?? '',
                latestUserItemId: offered.marker?.latestUserItemId ?? null
              }
            ],
            deps.now()
          )
    await deps.enqueue(async () => {
      try {
        await persist()
      } catch {
        deps.logger.warn('settling a restart offer failed', {
          scope: 'restart-offer-settle-one',
          operationId,
          sessionId: outcome.sessionId
        })
        const writes = unwritten.get(operationId) ?? new Map()
        writes.set(outcome.sessionId, persist)
        unwritten.set(operationId, writes)
      }
    })
  }

  return {
    read,
    flushUnwritten,
    list,
    settle,
    settleOne,
    dismiss: (sessionIds, beforeClearAll, audience) =>
      deps.enqueue(async () => {
        if (audience) {
          // Under capsule lock, keep unreadable/unshown agents and newer chats outside this audience.
          const hidden = (marker: AgentSessionResumeMarker) => {
            const record = deps.getRecord(marker.sessionId)
            return (
              record === null ||
              !audience(record.provider) ||
              (sessionIds === undefined && deps.savedByNewerOrca(marker.sessionId))
            )
          }
          if (sessionIds === undefined) {
            await beforeClearAll(audience)
          }
          // Process-local late writes serialize after dismissal, so this path needs no fence.
          return (
            (await deps.capsule?.dismiss(sessionIds ?? 'all', deps.now(), hidden)) ??
            NO_RECOVERY_DISMISSAL
          )
        }
        if (sessionIds !== undefined) {
          return (await deps.capsule?.dismiss(sessionIds, deps.now())) ?? NO_RECOVERY_DISMISSAL
        }
        await beforeClearAll()
        // Dismiss only shown records; newer chats belong to compatible builds.
        const keep = (marker: AgentSessionResumeMarker) => deps.savedByNewerOrca(marker.sessionId)
        return (await deps.capsule?.clearAll(deps.now(), keep)) ?? NO_RECOVERY_DISMISSAL
      })
  }
}
