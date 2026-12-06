import type { PreloadApi } from '../../../../../preload/api-types'
import type { GitWorktreeInfo } from '../../../../../shared/worktree/types'
import type { RemoveWorktreeResult } from '../../../../../shared/worktree/create-types'
import { worktreeRemovalReplyTimeoutMs } from '../../../../../shared/worktree/removal/archive-hook-removal-gate'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  invalidateRuntimeWorktreeCaches,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { scanOwnedWorkspaceCleanup } from '../../../store/slices/workspace-cleanup/workspace-cleanup-owned-scan'
import { registrationRemovalRpcOwner } from '../../../store/slices/worktrees/teardown/worktree-registration-removal-proof'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'

type WebWorktreesApi = NonNullable<Partial<PreloadApi>['worktrees']>

export function createWebWorktreeRemovalCalls(): Pick<
  WebWorktreesApi,
  'previewNestedRemoval' | 'remove'
> {
  return {
    previewNestedRemoval: ({ worktreeId, hostId }) =>
      callRuntimeResult<GitWorktreeInfo[]>('worktree.previewNestedRemoval', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        ...(hostId ? { hostId } : {})
      }),
    remove: async ({
      worktreeId,
      hostId,
      force,
      approvedNestedWorktrees,
      allowUnverifiedPtyStop,
      skipArchive,
      registrationOnly
    }) => {
      invalidateRuntimeWorktreeCaches()
      const params = {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        ...(hostId ? { hostId } : {}),
        force,
        // An older host strips registrationOnly; keeping the branch still holds there.
        ...(registrationOnly ? { registrationOnly: true, deleteBranch: false } : {}),
        ...(approvedNestedWorktrees ? { approvedNestedWorktrees } : {}),
        // Forward Force Delete waiver or paired clients stay wedged (#11960).
        allowUnverifiedPtyStop,
        runHooks: skipArchive !== true
      }
      const timeoutMs = worktreeRemovalReplyTimeoutMs(
        skipArchive !== true,
        approvedNestedWorktrees?.length
      )
      if (registrationOnly) {
        const target = {
          kind: 'environment' as const,
          environmentId: requireActiveEnvironment().id
        }
        const { proof } = await scanOwnedWorkspaceCleanup(
          target,
          { worktreeIds: [worktreeId], refreshActivity: true },
          { timeoutMs }
        )
        return callRuntimeRpc<RemoveWorktreeResult>(target, 'worktree.rm', params, {
          timeoutMs,
          ...registrationRemovalRpcOwner(proof, target, worktreeId)
        })
      }
      return callRuntimeResult<RemoveWorktreeResult>('worktree.rm', params, timeoutMs)
    }
  }
}
