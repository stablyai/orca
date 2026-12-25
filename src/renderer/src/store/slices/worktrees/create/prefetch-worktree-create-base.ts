import type { WorktreeSlice } from '../worktree-slice-contract'
import { callRuntimeRpc } from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createPrefetchWorktreeCreateBase(
  _set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['prefetchWorktreeCreateBase'] {
  return async (repoId, baseBranch) => {
    try {
      const target = runtimeTargetForRepoOwner(get(), repoId)
      if (!target) {
        return
      }
      if (target.kind === 'local') {
        await window.api.worktrees.prefetchCreateBase({
          repoId,
          ...(baseBranch ? { baseBranch } : {})
        })
        return
      }
      await callRuntimeRpc(
        target,
        'worktree.prefetchCreateBase',
        { repo: repoId, ...(baseBranch ? { baseBranch } : {}) },
        { timeoutMs: 30_000 }
      )
    } catch {
      // Why: prefetch is only a latency hedge; the create path awaits the same refresh and owns error reporting.
    }
  }
}
