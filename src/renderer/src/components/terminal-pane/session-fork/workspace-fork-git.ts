import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import { GIT_WORKING_TREE_CARRY_CAPABILITY } from '#shared/source-control/runtime/source-control-runtime-capabilities'
import {
  normalizeWorkingTreeCarryResult,
  type WorkingTreeCarryResult
} from '#shared/git/working-tree-carry/working-tree-carry-result'
import type { Worktree } from '#shared/worktree/types'
import type { resolveWorkspaceForkSource } from './workspace-fork-source'

type ResolvedSource = NonNullable<ReturnType<typeof resolveWorkspaceForkSource>>

export async function readWorkspaceForkStatus(source: ResolvedSource, signal?: AbortSignal) {
  const status = await getRuntimeGitStatus(
    { target: source.target, worktreeId: source.worktree.id, worktreePath: source.worktree.path },
    { includeLineStats: false, admissionTier: 'interactive', signal }
  )
  if (status.readError || !status.head || !status.branch || status.branch === '(detached)') {
    throw new Error(
      translate(
        'components.agentSessionFork.statusUnavailable',
        'Could not read the source branch and commit.'
      )
    )
  }
  return status
}

export function workspaceForkHostSupportsCarry(source: ResolvedSource): Promise<boolean> {
  return runtimeTargetSupportsCapability(source.target, GIT_WORKING_TREE_CARRY_CAPABILITY)
}

export type WorkspaceForkCarryFailure = {
  ok: false
  reason:
    | Extract<WorkingTreeCarryResult, { ok: false }>['reason']
    | 'outcome_unknown'
    | 'result_lost'
  detail?: string
}

// The host answers with these before it runs a request, so nothing was copied.
const REFUSED_BEFORE_RUNNING = new Set(['forbidden', 'invalid_argument', 'method_not_found'])

function neverRanOnHost(error: unknown): boolean {
  return (
    error instanceof RuntimeConnectionChangedBeforeSendError ||
    (error instanceof RuntimeRpcCallError && REFUSED_BEFORE_RUNNING.has(error.code))
  )
}

/** `unconfirmed` asks about a copy that may still be running, without starting another. */
export type WorkspaceForkCarryRequest = { id: string; unconfirmed: boolean }

export async function carryWorkspaceForkChanges(
  source: ResolvedSource,
  child: Pick<Worktree, 'id' | 'instanceId'>,
  request: WorkspaceForkCarryRequest
): Promise<Extract<WorkingTreeCarryResult, { ok: true }> | WorkspaceForkCarryFailure> {
  let sent = false
  const params = {
    worktree: toRuntimeWorktreeSelector(child.id),
    worktreeInstanceId: child.instanceId,
    sourceWorktree: toRuntimeWorktreeSelector(source.worktree.id),
    clientMutationId: request.id,
    ...(request.unconfirmed ? { clientMutationReplayOnly: true } : {})
  }
  try {
    const receipt = await callRuntimeRpc<unknown>(
      source.target,
      'git.carryWorkingTreeChanges',
      params,
      {
        timeoutMs: 90_000,
        beforeSend: () => {
          sent = true
        },
        ...(source.target.kind === 'environment'
          ? {
              paramsForStatus: (status) => {
                if (!status?.capabilities?.includes(GIT_WORKING_TREE_CARRY_CAPABILITY)) {
                  throw new Error('This host does not support copying worktree changes.')
                }
                return params
              }
            }
          : {})
      }
    )
    return normalizeWorkingTreeCarryResult(receipt) ?? { ok: false, reason: 'outcome_unknown' }
  } catch (error) {
    console.warn('[workspace-fork] copying changes', error)
    if (error instanceof RuntimeRpcCallError && error.code === RETRY_NOT_REPLAYABLE_CODE) {
      // The host keeps the record of a running copy, so without one nothing is running.
      return { ok: false, reason: 'result_lost' }
    }
    const mayBeRunning = request.unconfirmed || (sent && !neverRanOnHost(error))
    return {
      ok: false,
      reason: mayBeRunning ? 'outcome_unknown' : 'apply_failed',
      detail: readIpcErrorDetail(error)
    }
  }
}
