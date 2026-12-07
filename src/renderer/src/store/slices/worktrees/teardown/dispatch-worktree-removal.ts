import { showNestedWorktreePreservedBranchesToast } from '@/components/sidebar/workspace-actions/deletion/nested-worktree-preserved-branches-toast'
import {
  readWorkspaceProcessesRefusal,
  WorkspaceProcessesRefusedError
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../../../../runtime/rpc/targets/runtime-worktree-selector'
import type { RemoveWorktreeOptions } from './worktree-removal-options'
import { warnIfDetachedCommitsNotSaved } from './unsaved-detached-commits-toast'
import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import {
  getUnfinishedWorktreeRemovalError,
  isWorktreeRemovalReplyLost,
  settleLostWorktreeRemovalReply
} from './host-worktree-removal-state'
import {
  readStructuredSessionTeardownRefusal,
  StructuredSessionTeardownRefusedError,
  type WorktreeRemovalRefusedReply
} from '../../../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { RuntimeRpcCallError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { worktreeRemovalReplyTimeoutMs } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'

/** Carry hostId across every removal transport: repoId::path alone repeats across hosts and cannot identify the confirmed copy (STA-4343). */
export async function dispatchWorktreeRemoval(args: {
  worktreeId: string
  hostId: ExecutionHostId | undefined
  force: boolean | undefined
  skipArchive: boolean
  get: WorktreeSliceGet
  target: RuntimeClientTarget
  options: RemoveWorktreeOptions | undefined
  /** Re-checks mid-flight ownership immediately before the destructive call. */
  assertCurrent: () => void
}): Promise<RemoveWorktreeResult> {
  let reply: RemoveWorktreeResult | WorktreeRemovalRefusedReply
  try {
    reply = await requestWorktreeRemoval(args)
  } catch (error) {
    // An RPC failure that carries proof is the host's answer, not a lost reply.
    if (error instanceof RuntimeRpcCallError) {
      const refusal = readStructuredSessionTeardownRefusal(error.response.error.data)
      if (refusal) {
        throw new StructuredSessionTeardownRefusedError(error.message, refusal.observation, {
          cause: error
        })
      }
      const processesRefusal = readWorkspaceProcessesRefusal(error.response.error.data)
      if (processesRefusal) {
        throw new WorkspaceProcessesRefusedError(processesRefusal.processes, {
          cause: error,
          nested: processesRefusal.nested
        })
      }
    }
    // Without valid proof, an RPC runtime_error or any other thrown error still faces lost-reply recovery.
    if (args.options?.mode === 'forget-local' || !isWorktreeRemovalReplyLost(error)) {
      throw error
    }
    // Why: the host may still be deleting; its listing answers what the lost reply would have.
    await settleLostWorktreeRemovalReply(args.get, {
      worktreeId: args.worktreeId,
      hostId: args.hostId,
      replyError: error
    })
    return {}
  }
  // The host answered: decode outside recovery, so no reply text can start it.
  const result = readWorktreeRemovalReply(reply)
  showNestedWorktreePreservedBranchesToast(result?.nestedPreservedBranches)
  warnIfDetachedCommitsNotSaved(result)
  return result
}

function readWorktreeRemovalReply(
  reply: RemoveWorktreeResult | WorktreeRemovalRefusedReply
): RemoveWorktreeResult {
  // `!reply`: existing callers already tolerate an undefined reply from stale harnesses.
  if (!reply || !('refused' in reply)) {
    return reply
  }
  const refusal = readStructuredSessionTeardownRefusal(reply.refused)
  if (refusal && typeof reply.message === 'string') {
    throw new StructuredSessionTeardownRefusedError(reply.message, refusal.observation)
  }
  const processesRefusal = readWorkspaceProcessesRefusal(reply.refused)
  if (processesRefusal) {
    throw new WorkspaceProcessesRefusedError(processesRefusal.processes, {
      nested: processesRefusal.nested
    })
  }
  // Malformed proof is no proof: a plain failure, never a session reason and never a lost reply.
  throw new Error(
    typeof reply.message === 'string' ? reply.message : getUnfinishedWorktreeRemovalError()
  )
}

async function requestWorktreeRemoval(
  args: Parameters<typeof dispatchWorktreeRemoval>[0]
): Promise<RemoveWorktreeResult | WorktreeRemovalRefusedReply> {
  const { worktreeId, hostId, force, skipArchive, target, options } = args
  const forgetLocalOnly = options?.mode === 'forget-local'
  const snapshotPruneBatch = options?.snapshotPruneBatchId
    ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
    : {}
  if (forgetLocalOnly) {
    return window.api.worktrees.forgetLocal({ worktreeId, hostId, ...snapshotPruneBatch })
  }
  const beforeSend = () => {
    args.assertCurrent()
    options?.assertBeforeDispatch?.()
  }
  if (target.kind === 'local') {
    beforeSend()
    return window.api.worktrees.remove({
      worktreeId,
      hostId,
      force,
      ...(options?.approvedNestedWorktrees
        ? { approvedNestedWorktrees: options.approvedNestedWorktrees }
        : {}),
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      allowFailedArchiveHook: options?.allowFailedArchiveHook === true,
      ...workspaceProcessesParams(options),
      skipArchive,
      ...snapshotPruneBatch,
      ...(options?.requireMissingCheckout === true ? { requireMissingCheckout: true } : {})
    })
  }
  const effectiveHostId =
    options?.sameIdSurvivingHostId != null ? hostId : qualifyRuntimeCallHost(target, hostId)
  return callRuntimeRpc<RemoveWorktreeResult>(
    target,
    'worktree.rm',
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      ...(effectiveHostId ? { hostId: effectiveHostId } : {}),
      force,
      allowUnverifiedPtyStop: options?.allowUnverifiedPtyStop === true,
      // Send waiver only when true; older hosts silently strip unknown params at this version boundary.
      ...(options?.allowFailedArchiveHook === true ? { allowFailedArchiveHook: true } : {}),
      // Older hosts strip these and delete as before.
      ...workspaceProcessesParams(options),
      ...(options?.approvedNestedWorktrees
        ? { approvedNestedWorktrees: options.approvedNestedWorktrees }
        : {}),
      ...(options?.requireMissingCheckout === true ? { requireMissingCheckout: true } : {}),
      runHooks: !skipArchive
    },
    {
      // Why (#19334): the host may run an archive hook before it decides anything, then waits for
      // Git's delete before it replies; outlast both when a hook can run.
      timeoutMs: worktreeRemovalReplyTimeoutMs(
        !skipArchive,
        options?.approvedNestedWorktrees?.length
      ),
      beforeSend,
      // Deleting a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
      wake: true
    }
  )
}

export function qualifyRuntimeCallHost(
  target: RuntimeClientTarget,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | undefined {
  const parsedHost = parseExecutionHostId(hostId)
  if (
    target.kind === 'environment' &&
    parsedHost?.kind === 'runtime' &&
    parsedHost.environmentId === target.environmentId
  ) {
    return undefined
  }
  return hostId
}

function workspaceProcessesParams(
  options: RemoveWorktreeOptions | undefined
): Pick<RemoveWorktreeOptions, 'checkWorkspaceProcesses' | 'stopWorkspaceProcesses'> {
  return {
    ...(options?.checkWorkspaceProcesses === true ? { checkWorkspaceProcesses: true } : {}),
    ...(options?.stopWorkspaceProcesses
      ? { stopWorkspaceProcesses: options.stopWorkspaceProcesses }
      : {})
  }
}
