import type { Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { WorkerRecoveryOutcome } from '#shared/orchestration/workers/worker-quota-recovery'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { settleWorkerForCompletedDispatch } from '../../db/worker-dispatch/worker-dispatch-settlement'
import { transitionLifecycleWithDb } from '../../db/lifecycle-transition'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  captureWorktreeCheckpointFacts,
  createDefaultExternalEffectReconciler,
  type CommandRunner,
  type PullRequestProbe
} from './worker-external-effect-reconcilers'
import {
  recoverWorkerFromQuotaExhaustion,
  type LaunchSuccessorRequest,
  type WorkerQuotaRecoveryTrigger
} from './worker-quota-pool-recovery'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type WorkerQuotaRecoveryRuntimeDeps = {
  getDb: () => OrchestrationDb | null
  runtimeEpoch: string
  getBots: () => readonly Bot[]
  getDisabledAgents: () => readonly string[] | undefined
  resolveWorktreePath: (worktreeId: string | null) => Promise<string | null>
  getSessionWorkspaceId?: (sessionId: string) => string | null
  launchSuccessor: (request: LaunchSuccessorRequest) => Promise<{ dispatchId: string }>
  notify?: WorkerTurnStopReportDeps['notify']
  runCommand?: CommandRunner
  probePullRequest?: PullRequestProbe
  now?: () => number
}

function defaultSessionWorkspaceId(sessionId: string): string | null {
  try {
    return (
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.location.workspaceId ?? null
    )
  } catch {
    return null
  }
}

/** Resolves the owning bot id from the dispatch creator or run coordinator session workspace. */
export function resolveOwningBotForDispatch(
  db: OrchestrationDb,
  dispatchId: string,
  bots: readonly Bot[],
  getSessionWorkspaceId: (sessionId: string) => string | null = defaultSessionWorkspaceId
): Bot | null {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return null
  }
  const run = db.runs.getRun(dispatch.run_id)
  const sessionCandidates = [
    dispatch.creator_orca_session_id,
    run?.coordinator_orca_session_id
  ].filter(
    (value): value is NonNullable<typeof value> => typeof value === 'string' && value.length > 0
  )
  for (const sessionId of sessionCandidates) {
    const workspaceId = getSessionWorkspaceId(sessionId)
    if (!workspaceId) {
      continue
    }
    const bot = botOfHomeWorkspace(bots, workspaceId)
    if (bot) {
      return bot
    }
  }
  return null
}

/**
 * Atomically fences and retires the exhausted dispatch before launching its successor,
 * preventing concurrent writes from the old worker and freeing claimTaskForStart.
 */
export function retireExhaustedDispatchForSuccessor(
  db: OrchestrationDb,
  dispatchId: string,
  reason: string,
  now = Date.now()
): void {
  const revokedAt = new Date(now).toISOString()
  runLifecycleWriteTransaction(db.db, 'quota_recovery_retire_dispatch', () => {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (!dispatch) {
      return
    }
    if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
      transitionLifecycleWithDb(db.db, {
        entity: 'dispatch',
        id: dispatchId,
        from: dispatch.status,
        to: 'failed',
        projection: {
          last_failure: reason,
          capability_revoked_at: revokedAt,
          completed_at: revokedAt
        }
      })
      db.db
        .prepare(
          'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1 WHERE id = ?'
        )
        .run(dispatchId)
    } else if (!dispatch.capability_revoked_at) {
      db.db
        .prepare(
          'UPDATE dispatch_contexts SET capability_revoked_at = ?, consumer_generation = consumer_generation + 1 WHERE id = ?'
        )
        .run(revokedAt, dispatchId)
    }
    settleWorkerForCompletedDispatch(db.db, dispatchId)
    const task = db.tasks.getTask(dispatch.task_id)
    if (task && task.status === 'dispatched') {
      transitionLifecycleWithDb(db.db, {
        entity: 'task',
        id: task.id,
        from: 'dispatched',
        to: 'failed',
        projection: { completed_at: revokedAt }
      })
    }
  })
}

export function createWorkerQuotaRecoveryRuntimeHook(
  deps: WorkerQuotaRecoveryRuntimeDeps
): (trigger: WorkerQuotaRecoveryTrigger) => Promise<WorkerRecoveryOutcome | null> {
  const reconcileExternalEffect = createDefaultExternalEffectReconciler({
    resolveWorktreePath: deps.resolveWorktreePath,
    runCommand: deps.runCommand,
    probePullRequest: deps.probePullRequest
  })
  const getSessionWorkspaceId = deps.getSessionWorkspaceId ?? defaultSessionWorkspaceId

  return async (trigger) => {
    const db = deps.getDb()
    if (!db) {
      return null
    }
    const bots = deps.getBots()
    const ownerBot =
      resolveOwningBotForDispatch(db, trigger.dispatchId, bots, getSessionWorkspaceId) ??
      bots.find((entry) => entry.id === trigger.scopeId) ??
      null
    if (!ownerBot || !ownerBot.workerFallback?.enabled) {
      return {
        kind: 'skipped_disabled',
        reason: ownerBot
          ? 'Bot worker fallback policy is disabled.'
          : 'No owning bot resolved for worker dispatch.'
      }
    }
    const now = deps.now?.() ?? Date.now()
    const resolvedTrigger: WorkerQuotaRecoveryTrigger = {
      ...trigger,
      scopeId: ownerBot.id
    }
    return await recoverWorkerFromQuotaExhaustion(resolvedTrigger, {
      getDb: deps.getDb,
      runtimeEpoch: deps.runtimeEpoch,
      now: deps.now,
      resolvePolicy: (scopeId) => (scopeId === ownerBot.id ? ownerBot.workerFallback : undefined),
      isAgentAvailable: (candidate) =>
        isTuiAgentEnabled(candidate.agent, deps.getDisabledAgents())
          ? true
          : `Agent ${candidate.agent} is disabled on this host.`,
      captureCheckpoint: async (context) => {
        const worktreePath = await deps.resolveWorktreePath(context.worktreeId)
        return await captureWorktreeCheckpointFacts(worktreePath, deps.runCommand)
      },
      reconcileExternalEffect,
      retireInterruptedAttempt: async (dispatchId, reason) => {
        retireExhaustedDispatchForSuccessor(db, dispatchId, reason, now)
      },
      launchSuccessor: deps.launchSuccessor,
      notify: deps.notify
    })
  }
}
