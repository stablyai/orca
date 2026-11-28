// Keep actionable failures after offers are spent; retire on independent startup, a later accepted message, successful retry or dismissal.

import type {
  AgentSessionRecoveryCapsule,
  RecoveryResumeSettlement
} from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import {
  MAX_FAILURE_FIELD_LENGTH,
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
import { RESTART_CONTINUATION_SUPERSEDED } from './structured-agent-session-continuation-verdict'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

type FailureCapsule = Pick<
  AgentSessionRecoveryCapsule,
  'listFailed' | 'settleResume' | 'holdResume' | 'dismiss' | 'clearAll'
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
      reported: ReadonlySet<string>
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
  type Pending = { rows: Map<string, RecoveryResumeSettlement>; release: () => void }
  const unwritten = new Map<string, Pending>()
  let flushing: Promise<void> | undefined

  const remember = (operationId: string, rows: ReadonlyMap<string, RecoveryResumeSettlement>) => {
    if (rows.size === 0 || !deps.capsule) {
      return
    }
    let pending = unwritten.get(operationId)
    if (!pending) {
      pending = { rows: new Map(), release: deps.capsule.holdResume(operationId) }
      unwritten.set(operationId, pending)
    }
    for (const [sessionId, outcome] of rows) {
      pending.rows.set(sessionId, outcome)
    }
  }

  const flushUnwritten = (): Promise<void> => {
    const capsule = deps.capsule
    if (!capsule || unwritten.size === 0) {
      return Promise.resolve()
    }
    return (flushing ??= deps
      .enqueue(async () => {
        for (const [operationId, pending] of unwritten) {
          while (pending.rows.size > 0) {
            const rows = new Map(pending.rows)
            try {
              await capsule.settleResume(operationId, rows, deps.now())
            } catch {
              deps.logger.warn('settling restart offers failed', {
                scope: 'restart-offer-settle',
                operationId
              })
              break
            }
            for (const [sessionId, outcome] of rows) {
              if (pending.rows.get(sessionId) === outcome) {
                pending.rows.delete(sessionId)
              }
            }
          }
          if (pending.rows.size === 0) {
            unwritten.delete(operationId)
            pending.release()
          }
        }
      })
      .finally(() => {
        flushing = undefined
      }))
  }

  const unrecognizedJournal = (reason?: string, details?: { reason?: string }): boolean =>
    reason === 'agent_session_journal_unreadable' && details?.reason === 'journalWrittenByNewerOrca'

  const failureRecord = (
    sessionId: string,
    outcome: AgentSessionResumeFailureOutcome,
    reason: string,
    details: AgentSessionResumeFailureInput['details'],
    latestPrompt: string | undefined,
    marker?: AgentSessionResumeMarker
  ): AgentSessionResumeFailureInput => ({
    sessionId,
    failedAt: deps.now(),
    outcome,
    reason,
    ...(details ? { details } : {}),
    latestPrompt: latestPrompt?.slice(0, MAX_FAILURE_FIELD_LENGTH) ?? '',
    latestUserItemId: marker?.latestUserItemId ?? null
  })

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
      try {
        rows.push(...(await toRow(failure)))
      } catch {
        deps.logger.warn('reading a restart failure row failed', {
          scope: 'restart-failure-row',
          sessionId: failure.marker.sessionId
        })
      }
    }
    return rows
  }

  const settle: StructuredAgentSessionRestartFailureLedger['settle'] = async (
    operationId,
    outcomes,
    action
  ) => {
    const rows = new Map<string, RecoveryResumeSettlement>()
    for (const sessionId of action.markers.keys()) {
      if (!action.reported.has(sessionId)) {
        rows.set(sessionId, 'reopen')
      }
    }
    const prompts = new Map(
      action.candidates.map((candidate) => [candidate.sessionId, candidate.latestPrompt])
    )
    for (const outcome of outcomes) {
      const { sessionId, reason, details } = outcome
      if (
        action.reported.has(sessionId) ||
        reason === STRUCTURED_AGENT_SESSION_RESUME_NOT_ELIGIBLE ||
        unrecognizedJournal(reason, details)
      ) {
        continue
      }
      const superseded = reason === RESTART_CONTINUATION_SUPERSEDED
      rows.set(
        sessionId,
        superseded
          ? 'complete'
          : failureRecord(
              sessionId,
              outcome.outcome === 'resumed' ? 'unconfirmed' : 'refused',
              reason ?? 'agent_session_resume_refused',
              details,
              prompts.get(sessionId),
              action.markers.get(sessionId)
            )
      )
    }
    remember(operationId, rows)
    await flushUnwritten()
  }

  const settleOne: StructuredAgentSessionRestartFailureLedger['settleOne'] = async (
    operationId,
    outcome,
    offered
  ) => {
    const { sessionId, reason } = outcome
    const details = outcome.refusal?.details
    const failure = continuationFailureOutcome(outcome.outcome)
    const row = unrecognizedJournal(reason, details)
      ? 'reopen'
      : failure === null
        ? 'complete'
        : failureRecord(
            sessionId,
            failure,
            reason ?? outcome.outcome,
            details,
            offered.latestPrompt,
            offered.marker
          )
    remember(operationId, new Map([[sessionId, row]]))
    await flushUnwritten()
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
