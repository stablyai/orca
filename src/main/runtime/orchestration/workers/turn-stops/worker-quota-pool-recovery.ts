import {
  resolveWorkerQuotaPoolStrict,
  type BotWorkerFallbackCandidate,
  type BotWorkerFallbackPolicy
} from '#shared/bots/core/bot-worker-fallback'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import {
  isConfirmedQuotaExhaustion,
  type WorkerExhaustedPoolSummary,
  type WorkerRecoveryOutcome,
  type WorkerTaskCheckpoint
} from '#shared/orchestration/workers/worker-quota-recovery'
import { errorMessage } from '#shared/errors/error-message'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import type { WorkerRecoveryRecord } from '../../db/worker-recovery/worker-recovery-claims-store'
import {
  reconcileExternalEffects,
  type ExternalEffectReconciler
} from './worker-external-effect-reconcile'
import type { WorktreeCheckpointFacts } from './worker-external-effect-reconcilers'
import { pauseRecovery, selectAndLaunchSuccessor } from './worker-quota-pool-launch'

export type WorkerQuotaRecoveryTrigger = {
  taskId: string
  dispatchId: string
  turnKey: string
  worktreeId?: string | null
  scopeId: string
  interruptedAgent: string
  interruptedModel?: string
  interruptedEffort?: string
  interruptedPoolId?: string
  permissionMode?: AgentChatPermissionChoice
  permissionPending?: boolean
  requireStructuredMode?: boolean
  isTurnSuperseded?: () => boolean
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
  requireStructuredMode?: boolean
  resumeBrief: string
  checkpoint: WorkerTaskCheckpoint
  exhaustedPool: WorkerExhaustedPoolSummary
}

export type LaunchSuccessorResult =
  | { dispatchId: string }
  | {
      kind: 'ready' | 'starting'
      dispatchId: string
      permissionMode?: AgentChatPermissionChoice
    }
  | { kind: 'outcome_unknown'; dispatchId?: string; reason: string }
  | { kind: 'failed'; dispatchId?: string; reason: string }
  | { kind: 'unavailable'; reason: string }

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
  shouldAbortBeforeLaunch?: () => string | null
  launchSuccessor: (request: LaunchSuccessorRequest) => Promise<LaunchSuccessorResult>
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

  const poolMatch = input.interruptedPoolId
    ? { ok: true as const, poolId: input.interruptedPoolId }
    : resolveWorkerQuotaPoolStrict(
        policy,
        input.interruptedAgent,
        input.interruptedModel,
        input.interruptedEffort
      )
  const resetsAtIso =
    input.resetsAtMs !== undefined && Number.isFinite(input.resetsAtMs) && input.resetsAtMs > 0
      ? new Date(input.resetsAtMs).toISOString()
      : undefined
  const poolId = poolMatch.ok ? poolMatch.poolId : `ambiguous:${input.interruptedAgent}`
  const exhaustedPool: WorkerExhaustedPoolSummary = {
    poolId,
    fromAgent: input.interruptedAgent,
    ...(input.interruptedModel ? { fromModel: input.interruptedModel } : {}),
    ...(resetsAtIso ? { resetsAt: resetsAtIso } : {}),
    ...(input.failureText ? { reason: input.failureText } : {})
  }
  if (!poolMatch.ok) {
    return pauseRecovery({
      db,
      input,
      eventKey,
      status: 'paused_no_candidate',
      exhaustedPool,
      checkpointRevision: db.workerCheckpoints.getLatestCheckpoint(input.taskId)?.revision ?? 0,
      message: `${poolMatch.reason} Refusing to mark an unverified quota pool exhausted.`,
      now,
      notify: deps.notify
    })
  }

  try {
    return await executeClaimedRecovery({
      db,
      input,
      deps,
      eventKey,
      now,
      poolId,
      exhaustedPool,
      alreadyRetiredBeforeRestart: claim.alreadyRetiredBeforeRestart === true
    })
  } catch (error) {
    return pauseRecovery({
      db,
      input,
      eventKey,
      status: 'paused_no_candidate',
      exhaustedPool,
      checkpointRevision: db.workerCheckpoints.getLatestCheckpoint(input.taskId)?.revision ?? 0,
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
  eventKey: string
  now: number
  poolId: string
  exhaustedPool: WorkerExhaustedPoolSummary
  alreadyRetiredBeforeRestart: boolean
}): Promise<WorkerRecoveryOutcome> {
  const { db, input, deps, eventKey, now, poolId, exhaustedPool, alreadyRetiredBeforeRestart } =
    args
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
      ...(captured?.unregisteredEffects?.length
        ? { externalEffects: captured.unregisteredEffects }
        : {}),
      exhaustedPool,
      recordedBy: 'orca-quota-recovery'
    },
    now
  )
  const reconciled = await reconcileExternalEffects(
    checkpoint.externalEffects,
    { taskId: input.taskId, worktreeId: checkpoint.worktreeId, dispatchId: input.dispatchId },
    deps.reconcileExternalEffect,
    now
  )
  if (reconciled.changed) {
    checkpoint = db.workerCheckpoints.updateCheckpointForRecovery(
      input.taskId,
      { reconciledEffects: reconciled.effects, recordedBy: 'orca-quota-recovery' },
      now
    )
  }
  const latestUncertain = checkpoint.externalEffects.filter((e) => e.status === 'uncertain')
  if (reconciled.uncertain.length > 0 || latestUncertain.length > 0) {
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
      uncertainEffects: latestUncertain.length > 0 ? latestUncertain : reconciled.uncertain
    })
  }
  return await selectAndLaunchSuccessor({
    db,
    input,
    deps,
    eventKey,
    now,
    poolId,
    exhaustedPool,
    checkpoint,
    alreadyRetiredBeforeRestart
  })
}
