import {
  selectNextWorkerFallbackCandidate,
  workerCandidateKey
} from '#shared/bots/core/bot-worker-fallback'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  buildSuccessorResumeBrief,
  formatWorkerRecoveryReport,
  resolvePreservedPermissionMode,
  type WorkerExhaustedPoolSummary,
  type WorkerExternalEffect,
  type WorkerRecoveryOutcome,
  type WorkerRecoverySkipCandidate,
  type WorkerSuccessorSummary,
  type WorkerTaskCheckpoint
} from '#shared/orchestration/workers/worker-quota-recovery'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { stopReportId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import type {
  LaunchSuccessorResult,
  WorkerQuotaRecoveryDeps,
  WorkerQuotaRecoveryTrigger
} from './worker-quota-pool-recovery'

type NormalizedLaunchResult = Extract<LaunchSuccessorResult, { kind: string }>

function normalizeLaunchResult(result: LaunchSuccessorResult): NormalizedLaunchResult {
  if ('kind' in result) {
    return result
  }
  return { kind: 'ready', dispatchId: result.dispatchId }
}

function sendRecoveryReport(
  db: OrchestrationDb,
  dispatchId: string,
  fromHandle: string,
  eventKey: string,
  outcome: WorkerRecoveryOutcome,
  notify: WorkerTurnStopReportDeps['notify'] | undefined
): void {
  const report = formatWorkerRecoveryReport(outcome)
  if (!report) {
    return
  }
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return
  }
  const woken: [string, string][] = []
  const id = stopReportId(dispatchId, `quota-recovery:${eventKey}:${outcome.kind}`)
  try {
    escalateWorkerFailure(
      db,
      dispatch,
      {
        id,
        from: fromHandle,
        mailbox: () => dispatchReportMailbox(db, dispatch),
        describe: () => ({ subject: report.subject, body: report.body }),
        payload: { taskId: dispatch.task_id, dispatchId, handle: fromHandle, ...report.facts },
        ...(outcome.kind === 'resumed' ? { notice: true as const } : {})
      },
      (handle, type) => woken.push([handle, type])
    )
  } catch (error) {
    console.warn('[orchestration] failed to send quota recovery report', dispatchId, error)
    return
  }
  for (const [handle, type] of woken) {
    try {
      notify?.(handle, type, id)
    } catch (error) {
      console.warn('[orchestration] waking for quota recovery report failed', handle, error)
    }
  }
}

export function pauseRecovery(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  eventKey: string
  status: 'paused_uncertain' | 'paused_no_candidate'
  exhaustedPool: WorkerExhaustedPoolSummary
  checkpointRevision: number
  message: string
  now: number
  notify: WorkerTurnStopReportDeps['notify'] | undefined
  uncertainEffects?: WorkerExternalEffect[]
  skippedCandidates?: WorkerRecoverySkipCandidate[]
}): WorkerRecoveryOutcome {
  const { db, input, eventKey, status, exhaustedPool, checkpointRevision, message, now, notify } =
    args
  db.workerRecoveries.finalizeRecovery(eventKey, {
    status,
    exhaustedPool,
    pauseReason: message,
    ...(checkpointRevision > 0 ? { checkpointRevision } : {}),
    now
  })
  const base = { eventKey, exhaustedPool, checkpointRevision, message }
  const outcome: WorkerRecoveryOutcome =
    status === 'paused_uncertain'
      ? {
          kind: 'paused_uncertain_side_effect',
          ...base,
          uncertainEffects: args.uncertainEffects ?? []
        }
      : {
          kind: 'paused_no_safe_candidate',
          ...base,
          skippedCandidates: args.skippedCandidates ?? []
        }
  sendRecoveryReport(db, input.dispatchId, input.fromHandle, eventKey, outcome, notify)
  return outcome
}

function preLaunchAbortReason(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  deps: WorkerQuotaRecoveryDeps
  alreadyRetiredBeforeRestart: boolean
}): string | null {
  const { db, input, deps, alreadyRetiredBeforeRestart } = args
  if (db.workerStops.isWorkerStopRequested(input.dispatchId)) {
    return 'Worker stop was requested before successor launch.'
  }
  if (input.isTurnSuperseded?.()) {
    return 'Interrupted turn was superseded before successor launch.'
  }
  const hookAbort = deps.shouldAbortBeforeLaunch?.()
  if (hookAbort) {
    return hookAbort
  }
  const dispatch = db.dispatches.getDispatchContextById(input.dispatchId)
  if (!dispatch) {
    return 'Interrupted dispatch no longer exists.'
  }
  if (
    !alreadyRetiredBeforeRestart &&
    dispatch.status !== 'pending' &&
    dispatch.status !== 'dispatched'
  ) {
    return `Interrupted dispatch already settled (${dispatch.status}) before successor launch.`
  }
  const livePolicy = deps.resolvePolicy(input.scopeId)
  if (!livePolicy || !livePolicy.enabled) {
    return 'Bot worker fallback policy was disabled before successor launch.'
  }
  return null
}

function finalizeResumedLaunch(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  eventKey: string
  now: number
  exhaustedPool: WorkerExhaustedPoolSummary
  checkpoint: WorkerTaskCheckpoint
  draftSuccessor: WorkerSuccessorSummary
  launched: {
    kind: 'ready' | 'starting'
    dispatchId: string
    permissionMode?: AgentChatPermissionChoice
  }
  permissionMode: AgentChatPermissionChoice
  notify: WorkerTurnStopReportDeps['notify'] | undefined
}): WorkerRecoveryOutcome {
  const { db, input, eventKey, now, exhaustedPool, draftSuccessor, launched, notify } = args
  const successor: WorkerSuccessorSummary = {
    ...draftSuccessor,
    dispatchId: launched.dispatchId
  }
  const updatedCheckpoint = db.workerCheckpoints.updateCheckpointForRecovery(
    input.taskId,
    {
      worktreeId: args.checkpoint.worktreeId,
      dispatchId: launched.dispatchId,
      exhaustedPool,
      successor,
      recordedBy: 'orca-quota-recovery'
    },
    now
  )
  db.workerRecoveries.finalizeRecovery(eventKey, {
    status: 'resumed',
    exhaustedPool,
    successor,
    successorDispatchId: launched.dispatchId,
    checkpointRevision: updatedCheckpoint.revision,
    ...(launched.kind === 'starting' ? { pauseReason: 'Successor is still starting.' } : {}),
    now
  })
  const outcome: WorkerRecoveryOutcome = {
    kind: 'resumed',
    eventKey,
    exhaustedPool,
    successor,
    successorDispatchId: launched.dispatchId,
    checkpointRevision: updatedCheckpoint.revision,
    reconciledEffects: updatedCheckpoint.externalEffects,
    permissionMode: launched.permissionMode ?? args.permissionMode
  }
  sendRecoveryReport(db, input.dispatchId, input.fromHandle, eventKey, outcome, notify)
  return outcome
}

export async function selectAndLaunchSuccessor(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  deps: WorkerQuotaRecoveryDeps
  eventKey: string
  now: number
  poolId: string
  exhaustedPool: WorkerExhaustedPoolSummary
  checkpoint: WorkerTaskCheckpoint
  alreadyRetiredBeforeRestart: boolean
}): Promise<WorkerRecoveryOutcome> {
  const { db, input, deps, eventKey, now, poolId, exhaustedPool } = args
  let { checkpoint, alreadyRetiredBeforeRestart } = args
  const abortReason = preLaunchAbortReason({ db, input, deps, alreadyRetiredBeforeRestart })
  if (abortReason) {
    return pauseRecovery({
      db,
      input,
      eventKey,
      status: 'paused_no_candidate',
      exhaustedPool,
      checkpointRevision: checkpoint.revision,
      message: abortReason,
      now,
      notify: deps.notify
    })
  }
  const livePolicy = deps.resolvePolicy(input.scopeId)!
  const poolStates = db.workerQuotaPools.listPoolsMap(input.scopeId, now)
  const skippedUnavailable: WorkerRecoverySkipCandidate[] = []
  const rejectedKeys = new Set<string>()
  let retired = alreadyRetiredBeforeRestart

  for (;;) {
    const permissionByKey = new Map<string, AgentChatPermissionChoice>()
    const selection = selectNextWorkerFallbackCandidate({
      policy: livePolicy,
      poolStates,
      now,
      excludedPools: new Set([poolId]),
      currentCandidate: {
        agent: input.interruptedAgent,
        model: input.interruptedModel,
        effort: input.interruptedEffort
      },
      isAgentAvailable: (candidate) => {
        if (rejectedKeys.has(workerCandidateKey(candidate))) {
          return 'Preflight rejected candidate before launch.'
        }
        return deps.isAgentAvailable ? deps.isAgentAvailable(candidate) : true
      },
      checkPermission: (candidate) => {
        const check = resolvePreservedPermissionMode(input.permissionMode, candidate.agent, {
          acquisitionPending: input.permissionPending
        })
        if (check.ok) {
          permissionByKey.set(workerCandidateKey(candidate), check.mode)
        }
        return check
      }
    })
    if (selection.kind === 'none') {
      return pauseRecovery({
        db,
        input,
        eventKey,
        status: 'paused_no_candidate',
        exhaustedPool,
        checkpointRevision: checkpoint.revision,
        message: 'No approved candidate outside exhausted pools can safely resume this task.',
        now,
        notify: deps.notify,
        skippedCandidates: [
          ...selection.skipped.filter((s) => !rejectedKeys.has(workerCandidateKey(s))),
          ...skippedUnavailable
        ]
      })
    }

    const { candidate, quotaPool } = selection
    const permissionMode = permissionByKey.get(workerCandidateKey(candidate))!
    const draftSuccessor: WorkerSuccessorSummary = {
      agent: candidate.agent,
      ...(candidate.model ? { model: candidate.model } : {}),
      ...(candidate.effort ? { effort: candidate.effort } : {}),
      quotaPool
    }
    const resumeBrief = buildSuccessorResumeBrief({
      checkpoint,
      exhaustedPool,
      successor: draftSuccessor,
      permissionMode
    })
    const finalAbort = preLaunchAbortReason({
      db,
      input,
      deps,
      alreadyRetiredBeforeRestart: retired
    })
    if (finalAbort) {
      return pauseRecovery({
        db,
        input,
        eventKey,
        status: 'paused_no_candidate',
        exhaustedPool,
        checkpointRevision: checkpoint.revision,
        message: finalAbort,
        now,
        notify: deps.notify
      })
    }
    if (!retired && deps.retireInterruptedAttempt) {
      await deps.retireInterruptedAttempt(
        input.dispatchId,
        input.failureText ?? `Quota pool ${exhaustedPool.poolId} exhausted.`
      )
      retired = true
    }
    const launched = normalizeLaunchResult(
      await deps.launchSuccessor({
        taskId: input.taskId,
        retryOfDispatchId: input.dispatchId,
        worktreeId: checkpoint.worktreeId,
        candidate,
        quotaPool,
        permissionMode,
        ...(input.requireStructuredMode ? { requireStructuredMode: true } : {}),
        resumeBrief,
        checkpoint,
        exhaustedPool
      })
    )
    if (launched.kind === 'unavailable') {
      rejectedKeys.add(workerCandidateKey(candidate))
      skippedUnavailable.push({
        agent: candidate.agent,
        ...(candidate.model ? { model: candidate.model } : {}),
        ...(candidate.effort ? { effort: candidate.effort } : {}),
        quotaPool,
        reason: 'agent_unavailable',
        detail: launched.reason
      })
      continue
    }
    if (launched.kind === 'outcome_unknown') {
      return pauseRecovery({
        db,
        input,
        eventKey,
        status: 'paused_uncertain',
        exhaustedPool,
        checkpointRevision: checkpoint.revision,
        message: `Successor launch outcome is unknown; refusing duplicate retry: ${launched.reason}`,
        now,
        notify: deps.notify
      })
    }
    if (launched.kind === 'failed') {
      return pauseRecovery({
        db,
        input,
        eventKey,
        status: 'paused_no_candidate',
        exhaustedPool,
        checkpointRevision: checkpoint.revision,
        message: `Successor launch failed: ${launched.reason}`,
        now,
        notify: deps.notify
      })
    }
    return finalizeResumedLaunch({
      db,
      input,
      eventKey,
      now,
      exhaustedPool,
      checkpoint,
      draftSuccessor,
      launched,
      permissionMode,
      notify: deps.notify
    })
  }
}
