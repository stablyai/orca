import {
  findCandidateQuotaPoolForWorker,
  selectNextWorkerFallbackCandidate,
  type BotWorkerFallbackCandidate,
  type BotWorkerFallbackPolicy
} from '#shared/bots/core/bot-worker-fallback'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  buildSuccessorResumeBrief,
  formatWorkerRecoveryReport,
  isConfirmedQuotaExhaustion,
  resolvePreservedPermissionMode,
  type WorkerExhaustedPoolSummary,
  type WorkerExternalEffect,
  type WorkerRecoveryOutcome,
  type WorkerRecoverySkipCandidate,
  type WorkerSuccessorSummary,
  type WorkerTaskCheckpoint
} from '#shared/orchestration/workers/worker-quota-recovery'
import { errorMessage } from '#shared/errors/error-message'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { stopReportId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import type { WorkerRecoveryRecord } from '../../db/worker-recovery/worker-recovery-claims-store'
import {
  reconcileExternalEffects,
  type ExternalEffectReconciler
} from './worker-external-effect-reconcile'
import type { WorktreeCheckpointFacts } from './worker-external-effect-reconcilers'

export type WorkerQuotaRecoveryTrigger = {
  taskId: string
  dispatchId: string
  turnKey: string
  worktreeId?: string | null
  scopeId: string
  interruptedAgent: string
  interruptedModel?: string
  interruptedEffort?: string
  permissionMode?: AgentChatPermissionChoice
  failureKind?: string
  failureText?: string
  resetsAtMs?: number
  fromHandle: string
}

export type LaunchSuccessorRequest = {
  taskId: string
  retryOfDispatchId: string
  worktreeId: string | null
  candidate: BotWorkerFallbackCandidate
  quotaPool: string
  permissionMode: AgentChatPermissionChoice
  resumeBrief: string
  checkpoint: WorkerTaskCheckpoint
  exhaustedPool: WorkerExhaustedPoolSummary
}

export type WorkerQuotaRecoveryDeps = {
  getDb: () => OrchestrationDb | null
  runtimeEpoch: string
  now?: () => number
  resolvePolicy: (scopeId: string) => BotWorkerFallbackPolicy | undefined
  isAgentAvailable?: (candidate: BotWorkerFallbackCandidate) => boolean | string
  captureCheckpoint?: (context: {
    taskId: string
    dispatchId: string
    worktreeId: string | null
  }) => Promise<WorktreeCheckpointFacts>
  reconcileExternalEffect?: ExternalEffectReconciler
  retireInterruptedAttempt?: (dispatchId: string, reason: string) => Promise<void>
  launchSuccessor: (request: LaunchSuccessorRequest) => Promise<{ dispatchId: string }>
  notify?: WorkerTurnStopReportDeps['notify']
}

function eventKeyFor(dispatchId: string, turnKey: string): string {
  return `${dispatchId}:${turnKey}`
}

function outcomeFromExistingRecord(record: WorkerRecoveryRecord): WorkerRecoveryOutcome {
  return {
    kind: 'skipped_already_active',
    eventKey: record.eventKey,
    ...(record.successorDispatchId ? { existingDispatchId: record.successorDispatchId } : {}),
    duplicate: true,
    previousStatus: record.status
  }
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
        payload: {
          taskId: dispatch.task_id,
          dispatchId,
          handle: fromHandle,
          ...report.facts
        },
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

function pauseRecovery(args: {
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

/**
 * Single owner for recovering an interrupted worker after confirmed quota exhaustion.
 * Never switches the coordinating bot and enforces atomic single-active-worker ownership.
 */
export async function recoverWorkerFromQuotaExhaustion(
  input: WorkerQuotaRecoveryTrigger,
  deps: WorkerQuotaRecoveryDeps
): Promise<WorkerRecoveryOutcome> {
  if (!isConfirmedQuotaExhaustion(input.failureKind)) {
    return { kind: 'skipped_non_quota', failureKind: input.failureKind }
  }

  const policy = deps.resolvePolicy(input.scopeId)
  if (!policy || !policy.enabled || policy.candidates.length === 0) {
    return {
      kind: 'skipped_disabled',
      reason: !policy
        ? 'No worker fallback policy configured for bot.'
        : !policy.enabled
          ? 'Worker fallback policy is disabled.'
          : 'No approved worker fallback candidates configured.'
    }
  }

  const db = deps.getDb()
  if (!db) {
    return { kind: 'skipped_disabled', reason: 'Orchestration database unavailable.' }
  }

  const dispatch = db.dispatches.getDispatchContextById(input.dispatchId)
  if (!dispatch || dispatch.task_id !== input.taskId) {
    return { kind: 'skipped_disabled', reason: 'Dispatch no longer matches task.' }
  }
  if (db.workerStops.isWorkerStopRequested(input.dispatchId)) {
    return { kind: 'skipped_disabled', reason: 'Worker stop was explicitly requested.' }
  }

  const now = deps.now?.() ?? Date.now()
  const eventKey = eventKeyFor(input.dispatchId, input.turnKey)
  const claim = db.workerRecoveries.tryClaimRecovery({
    eventKey,
    taskId: input.taskId,
    dispatchId: input.dispatchId,
    scopeId: input.scopeId,
    runtimeEpoch: deps.runtimeEpoch,
    now
  })
  if (claim.kind === 'duplicate') {
    return outcomeFromExistingRecord(claim.record)
  }
  if (claim.kind === 'already_claiming') {
    return {
      kind: 'skipped_already_active',
      eventKey,
      existingDispatchId: claim.record.dispatchId,
      previousStatus: claim.record.status
    }
  }
  if (claim.kind === 'already_active') {
    return {
      kind: 'skipped_already_active',
      eventKey,
      existingDispatchId: claim.existingDispatchId
    }
  }

  const poolId = findCandidateQuotaPoolForWorker(
    policy,
    input.interruptedAgent,
    input.interruptedModel
  )
  const resetsAtIso =
    input.resetsAtMs !== undefined && Number.isFinite(input.resetsAtMs) && input.resetsAtMs > 0
      ? new Date(input.resetsAtMs).toISOString()
      : undefined
  const exhaustedPool: WorkerExhaustedPoolSummary = {
    poolId,
    fromAgent: input.interruptedAgent,
    ...(input.interruptedModel ? { fromModel: input.interruptedModel } : {}),
    ...(resetsAtIso ? { resetsAt: resetsAtIso } : {}),
    ...(input.failureText ? { reason: input.failureText } : {})
  }

  try {
    return await executeClaimedRecovery({
      db,
      input,
      deps,
      policy,
      eventKey,
      now,
      poolId,
      exhaustedPool
    })
  } catch (error) {
    const latestCheckpoint = db.workerCheckpoints.getLatestCheckpoint(input.taskId)
    return pauseRecovery({
      db,
      input,
      eventKey,
      status: 'paused_no_candidate',
      exhaustedPool,
      checkpointRevision: latestCheckpoint?.revision ?? 0,
      message: `Successor worker launch failed: ${errorMessage(error)}`,
      now,
      notify: deps.notify
    })
  }
}

async function executeClaimedRecovery(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  deps: WorkerQuotaRecoveryDeps
  policy: BotWorkerFallbackPolicy
  eventKey: string
  now: number
  poolId: string
  exhaustedPool: WorkerExhaustedPoolSummary
}): Promise<WorkerRecoveryOutcome> {
  const { db, input, deps, policy, eventKey, now, poolId, exhaustedPool } = args
  // Persist pool exhaustion before candidate selection so sibling candidates share the skip durably.
  db.workerQuotaPools.markExhausted({
    scopeId: input.scopeId,
    poolId,
    now,
    ...(input.resetsAtMs !== undefined ? { resetsAtMs: input.resetsAtMs } : {}),
    sourceDispatchId: input.dispatchId,
    sourceAgent: input.interruptedAgent,
    ...(input.interruptedModel ? { sourceModel: input.interruptedModel } : {}),
    ...(input.failureText ? { reason: input.failureText } : {})
  })

  const resolvedWorktreeId =
    input.worktreeId ?? db.workerDispatches.getWorkerDispatch(input.dispatchId)?.worktree_id ?? null
  const captured = deps.captureCheckpoint
    ? await deps
        .captureCheckpoint({
          taskId: input.taskId,
          dispatchId: input.dispatchId,
          worktreeId: resolvedWorktreeId
        })
        .catch(() => undefined)
    : undefined
  let checkpoint = db.workerCheckpoints.updateCheckpointForRecovery(
    input.taskId,
    {
      worktreeId: resolvedWorktreeId,
      dispatchId: input.dispatchId,
      ...(captured?.branch !== undefined ? { branch: captured.branch } : {}),
      ...(captured?.headSha !== undefined ? { headSha: captured.headSha } : {}),
      ...(captured?.dirty !== undefined ? { dirty: captured.dirty } : {}),
      ...(captured?.pendingChanges.length ? { pendingChanges: captured.pendingChanges } : {}),
      exhaustedPool,
      recordedBy: 'orca-quota-recovery'
    },
    now
  )

  // Reconcile uncertain external actions (pushes, PRs, deploys, etc.) before starting any retry.
  const reconciled = await reconcileExternalEffects(
    checkpoint.externalEffects,
    { taskId: input.taskId, worktreeId: checkpoint.worktreeId, dispatchId: input.dispatchId },
    deps.reconcileExternalEffect,
    now
  )
  if (reconciled.changed) {
    checkpoint = db.workerCheckpoints.updateCheckpointForRecovery(
      input.taskId,
      { externalEffects: reconciled.effects, recordedBy: 'orca-quota-recovery' },
      now
    )
  }
  if (reconciled.uncertain.length > 0) {
    return pauseRecovery({
      db,
      input,
      eventKey,
      status: 'paused_uncertain',
      exhaustedPool,
      checkpointRevision: checkpoint.revision,
      message: 'Paused because prior external side effects could not be confirmed before retrying.',
      now,
      notify: deps.notify,
      uncertainEffects: reconciled.uncertain
    })
  }

  return await selectAndLaunchSuccessor({
    db,
    input,
    deps,
    policy,
    eventKey,
    now,
    poolId,
    exhaustedPool,
    checkpoint
  })
}

async function selectAndLaunchSuccessor(args: {
  db: OrchestrationDb
  input: WorkerQuotaRecoveryTrigger
  deps: WorkerQuotaRecoveryDeps
  policy: BotWorkerFallbackPolicy
  eventKey: string
  now: number
  poolId: string
  exhaustedPool: WorkerExhaustedPoolSummary
  checkpoint: WorkerTaskCheckpoint
}): Promise<WorkerRecoveryOutcome> {
  const { db, input, deps, policy, eventKey, now, poolId, exhaustedPool } = args
  let checkpoint = args.checkpoint
  const poolStates = db.workerQuotaPools.listPoolsMap(input.scopeId, now)
  const permissionByKey = new Map<string, AgentChatPermissionChoice>()
  const selection = selectNextWorkerFallbackCandidate({
    policy,
    poolStates,
    now,
    excludedPools: new Set([poolId]),
    currentCandidate: {
      agent: input.interruptedAgent,
      model: input.interruptedModel,
      effort: input.interruptedEffort
    },
    isAgentAvailable: deps.isAgentAvailable,
    checkPermission: (candidate) => {
      const check = resolvePreservedPermissionMode(input.permissionMode, candidate.agent)
      if (check.ok) {
        permissionByKey.set(
          `${candidate.agent}\0${candidate.model ?? ''}\0${candidate.effort ?? ''}`,
          check.mode
        )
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
      skippedCandidates: selection.skipped
    })
  }

  const { candidate, quotaPool } = selection
  const permissionMode =
    permissionByKey.get(
      `${candidate.agent}\0${candidate.model ?? ''}\0${candidate.effort ?? ''}`
    ) ?? 'ask'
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
  if (deps.retireInterruptedAttempt) {
    await deps.retireInterruptedAttempt(
      input.dispatchId,
      input.failureText ?? `Quota pool ${exhaustedPool.poolId} exhausted.`
    )
  }
  const launched = await deps.launchSuccessor({
    taskId: input.taskId,
    retryOfDispatchId: input.dispatchId,
    worktreeId: checkpoint.worktreeId,
    candidate,
    quotaPool,
    permissionMode,
    resumeBrief,
    checkpoint,
    exhaustedPool
  })
  const successor: WorkerSuccessorSummary = { ...draftSuccessor, dispatchId: launched.dispatchId }
  checkpoint = db.workerCheckpoints.updateCheckpointForRecovery(
    input.taskId,
    {
      worktreeId: checkpoint.worktreeId,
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
    checkpointRevision: checkpoint.revision,
    now
  })
  const outcome: WorkerRecoveryOutcome = {
    kind: 'resumed',
    eventKey,
    exhaustedPool,
    successor,
    successorDispatchId: launched.dispatchId,
    checkpointRevision: checkpoint.revision,
    reconciledEffects: checkpoint.externalEffects,
    permissionMode
  }
  sendRecoveryReport(db, input.dispatchId, input.fromHandle, eventKey, outcome, deps.notify)
  return outcome
}
