import type {
  WorkerExternalEffect,
  WorkerQuotaPoolRecord,
  WorkerTaskCheckpoint,
  WorkerVerificationCheck
} from '#shared/orchestration/workers/worker-quota-recovery'
import {
  WORKER_EXTERNAL_EFFECT_KINDS,
  WORKER_EXTERNAL_EFFECT_STATUSES,
  WORKER_VERIFICATION_STATUSES
} from '#shared/orchestration/workers/worker-quota-recovery'
import type { CommandHandler } from '../../dispatch/dispatch'
import {
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { printResult } from '../../output/command-result-output'
import { RuntimeClientError } from '../../runtime/connection/types'

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseVerificationFlag(raw: string): WorkerVerificationCheck {
  const parts = raw.split(':')
  const statusIndex = parts.findIndex((segment) =>
    WORKER_VERIFICATION_STATUSES.some((entry) => entry === segment)
  )
  const validStatus =
    statusIndex !== -1
      ? WORKER_VERIFICATION_STATUSES.find((entry) => entry === parts[statusIndex])
      : undefined
  if (!validStatus || statusIndex === -1) {
    invalid(
      `Invalid --check format "${raw}". Use <command>:<passed|failed|not_run|unknown>[:<summary>].`
    )
  }
  const command = parts.slice(0, statusIndex).join(':').trim()
  const summary = parts
    .slice(statusIndex + 1)
    .join(':')
    .trim()
  return {
    ...(command ? { command } : {}),
    status: validStatus,
    ...(summary ? { summary } : {}),
    checkedAt: new Date().toISOString()
  }
}

function parseEffectFlag(raw: string): WorkerExternalEffect {
  const [kind, status, target, ...rest] = raw.split(':')
  const validKind = WORKER_EXTERNAL_EFFECT_KINDS.find((entry) => entry === kind)
  if (!validKind) {
    invalid(
      `Invalid --effect kind "${kind ?? ''}". Use one of: ${WORKER_EXTERNAL_EFFECT_KINDS.join(', ')}.`
    )
  }
  const validStatus = WORKER_EXTERNAL_EFFECT_STATUSES.find((entry) => entry === status)
  if (!validStatus) {
    invalid(
      `Invalid --effect status "${status ?? ''}". Use one of: ${WORKER_EXTERNAL_EFFECT_STATUSES.join(', ')}.`
    )
  }
  const reference = rest.join(':').trim()
  return {
    kind: validKind,
    status: validStatus,
    ...(target?.trim() ? { target: target.trim() } : {}),
    ...(reference ? { reference } : {}),
    observedAt: new Date().toISOString()
  }
}

function formatCheckpointSummary(
  checkpoint: WorkerTaskCheckpoint | null,
  recovery?: {
    status: string
    exhaustedPool?: { poolId: string; resetsAt?: string }
    successor?: { agent: string; model?: string; quotaPool: string; dispatchId?: string }
    pauseReason?: string
  } | null
): string {
  if (!checkpoint) {
    return recovery
      ? `No checkpoint saved. Latest recovery: ${recovery.status}`
      : 'No checkpoint found.'
  }
  const lines = [
    `task=${checkpoint.taskId} rev=${checkpoint.revision} worktree=${checkpoint.worktreeId ?? 'none'} updated=${checkpoint.updatedAt}`
  ]
  if (checkpoint.branch || checkpoint.headSha) {
    lines.push(
      `git: branch=${checkpoint.branch ?? 'detached'} head=${checkpoint.headSha ?? 'unknown'} dirty=${checkpoint.dirty ?? 'unknown'}`
    )
  }
  if (checkpoint.summary) {
    lines.push(`summary: ${checkpoint.summary}`)
  }
  if (checkpoint.completedSteps.length > 0) {
    lines.push(`completed: ${checkpoint.completedSteps.join('; ')}`)
  }
  if (checkpoint.pendingChanges.length > 0) {
    lines.push(`pending: ${checkpoint.pendingChanges.join('; ')}`)
  }
  if (checkpoint.verification.length > 0) {
    lines.push(
      `verification: ${checkpoint.verification.map((c) => `${c.command ?? 'check'}=${c.status}`).join(', ')}`
    )
  }
  if (checkpoint.externalEffects.length > 0) {
    lines.push(
      `effects: ${checkpoint.externalEffects.map((e) => `${e.kind}:${e.status}${e.target ? `(${e.target})` : ''}`).join(', ')}`
    )
  }
  if (checkpoint.exhaustedPool) {
    lines.push(
      `exhaustedPool: ${checkpoint.exhaustedPool.poolId}${checkpoint.exhaustedPool.resetsAt ? ` (resets ${checkpoint.exhaustedPool.resetsAt})` : ''}`
    )
  }
  if (checkpoint.successor) {
    lines.push(
      `successor: ${checkpoint.successor.agent}${checkpoint.successor.model ? `:${checkpoint.successor.model}` : ''} pool=${checkpoint.successor.quotaPool}${checkpoint.successor.dispatchId ? ` dispatch=${checkpoint.successor.dispatchId}` : ''}`
    )
  }
  if (recovery && recovery.pauseReason) {
    lines.push(`pauseReason: ${recovery.pauseReason}`)
  }
  return lines.join('\n')
}

export const ORCHESTRATION_WORKER_RECOVERY_HANDLERS: Record<string, CommandHandler> = {
  'orchestration checkpoint-record': async ({ flags, client, json }) => {
    const taskId = getRequiredStringFlag(flags, 'task')
    const worktreeId = getPresentStringFlag(flags, 'worktree')
    const dispatchId = getPresentStringFlag(flags, 'dispatch')
    const branch = getPresentStringFlag(flags, 'branch')
    const headSha = getPresentStringFlag(flags, 'head')
    const summary = getPresentStringFlag(flags, 'summary')
    const result = await client.call<{ checkpoint: WorkerTaskCheckpoint }>(
      'orchestration.checkpointRecord',
      {
        taskId,
        ...(worktreeId !== undefined ? { worktreeId } : {}),
        ...(dispatchId !== undefined ? { dispatchId } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ...(headSha !== undefined ? { headSha } : {}),
        ...(flags.has('dirty') ? { dirty: true } : {}),
        completedSteps: getRepeatedStringFlag(flags, 'completed'),
        pendingChanges: getRepeatedStringFlag(flags, 'pending'),
        verification: getRepeatedStringFlag(flags, 'check').map(parseVerificationFlag),
        externalEffects: getRepeatedStringFlag(flags, 'effect').map(parseEffectFlag),
        ...(summary !== undefined ? { summary } : {})
      }
    )
    printResult(result, json, ({ checkpoint }) => formatCheckpointSummary(checkpoint))
  },

  'orchestration checkpoint-read': async ({ flags, client, json }) => {
    const task = getPresentStringFlag(flags, 'task')
    const worktree = getPresentStringFlag(flags, 'worktree')
    if (!task && !worktree) {
      invalid('Pass --task or --worktree.')
    }
    const result = await client.call<{
      checkpoint: WorkerTaskCheckpoint | null
      recovery: {
        status: string
        exhaustedPool?: { poolId: string; resetsAt?: string }
        successor?: { agent: string; model?: string; quotaPool: string; dispatchId?: string }
        pauseReason?: string
      } | null
    }>('orchestration.checkpointRead', {
      ...(task ? { task } : {}),
      ...(worktree ? { worktree } : {})
    })
    printResult(result, json, ({ checkpoint, recovery }) =>
      formatCheckpointSummary(checkpoint, recovery)
    )
  },

  'orchestration quota-pools': async ({ flags, client, json }) => {
    const scopeId = getRequiredStringFlag(flags, 'scope')
    const task = getPresentStringFlag(flags, 'task')
    const result = await client.call<{
      scopeId: string
      pools: WorkerQuotaPoolRecord[]
      latestRecovery: {
        status: string
        exhaustedPool?: { poolId: string }
        successor?: { agent: string; model?: string; quotaPool: string; dispatchId?: string }
      } | null
    }>('orchestration.quotaPoolsList', {
      scopeId,
      ...(task ? { task } : {})
    })
    printResult(result, json, ({ scopeId: scope, pools, latestRecovery }) => {
      const lines =
        pools.length === 0
          ? [`No quota pool records for ${scope}.`]
          : pools.map(
              (p) =>
                `${p.poolId}: ${p.state}${p.resetsAt ? ` (resets ${p.resetsAt})` : ''}${p.sourceAgent ? ` source=${p.sourceAgent}${p.sourceModel ? `:${p.sourceModel}` : ''}` : ''}${p.reactivatedAt ? ` reactivated=${p.reactivatedAt}` : ''}`
            )
      if (latestRecovery) {
        lines.push(
          `latestRecovery: ${latestRecovery.status}${latestRecovery.exhaustedPool ? ` exhausted=${latestRecovery.exhaustedPool.poolId}` : ''}${latestRecovery.successor ? ` successor=${latestRecovery.successor.agent} (${latestRecovery.successor.quotaPool})` : ''}`
        )
      }
      return lines.join('\n')
    })
  },

  'orchestration quota-pool-reset': async ({ flags, client, json }) => {
    const scopeId = getRequiredStringFlag(flags, 'scope')
    const poolId = getRequiredStringFlag(flags, 'pool')
    const result = await client.call<{ pool: WorkerQuotaPoolRecord }>(
      'orchestration.quotaPoolReactivate',
      { scopeId, poolId }
    )
    printResult(
      result,
      json,
      ({ pool }) => `Reactivated quota pool ${pool.poolId} for ${pool.scopeId} (${pool.state}).`
    )
  }
}
