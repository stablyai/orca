import { randomUUID } from 'node:crypto'
import type {
  ForceDeleteWorktreeBranchResult,
  RemoveWorktreeResult
} from '../../../shared/worktree/create-types'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { preservedBranchCleanupScopeKey } from '../../../shared/git/branches/preserved-branch-cleanup'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PreservedBranchCleanupTarget } from './runtime-preserved-branch-force-delete'

export class RuntimePreservedBranchCleanup {
  private readonly targets = new Map<string, PreservedBranchCleanupTarget>()

  constructor(private readonly getStore: () => RuntimeStore | null) {}

  remember(
    worktreeId: string,
    hostId: ExecutionHostId | undefined,
    result: RemoveWorktreeResult | undefined,
    fallbackHead: string | undefined,
    pushTarget: GitPushTarget | undefined
  ): void {
    if (result?.preservedBranch) {
      const head = result.preservedBranch.head ?? fallbackHead
      if (!head) {
        throw new Error(
          `Cannot safely offer force-delete for preserved branch "${result.preservedBranch.branchName}" without its saved commit.`
        )
      }
      // A checkout can be recreated at the same path, branch and commit.
      const cleanupId = randomUUID()
      result.preservedBranch = { ...result.preservedBranch, cleanupId }
      this.targets.set(preservedBranchCleanupScopeKey({ worktreeId, hostId }), {
        worktreeId,
        ...(hostId ? { hostId } : {}),
        branchName: result.preservedBranch.branchName,
        cleanupId,
        head,
        ...(pushTarget ? { pushTarget } : {})
      })
      return
    }
    this.delete(worktreeId, hostId)
  }

  delete(worktreeId: string, hostId?: ExecutionHostId): void {
    this.targets.delete(preservedBranchCleanupScopeKey({ worktreeId, hostId }))
  }

  retirement(worktreeId: string, hostId?: ExecutionHostId) {
    const key = preservedBranchCleanupScopeKey({ worktreeId, hostId })
    const target = this.targets.get(key)
    if (!target) {
      return undefined
    }
    return async () => {
      // Keep the replacement checkout registered until any admitted ref write and rollback settle.
      target.retiring = true
      await target.deleting?.catch(() => {})
      if (this.targets.get(key) === target) {
        this.targets.delete(key)
      }
    }
  }

  preserveHead(
    result: RemoveWorktreeResult | undefined,
    fallbackHead: string | undefined
  ): RemoveWorktreeResult {
    if (!result?.preservedBranch || result.preservedBranch.head || !fallbackHead) {
      return result ?? {}
    }
    return {
      ...result,
      preservedBranch: { ...result.preservedBranch, head: fallbackHead }
    }
  }

  async forceDelete(
    worktreeSelector: string,
    branchName: string,
    expectedHead: string,
    hostId?: string,
    cleanupId?: string
  ): Promise<ForceDeleteWorktreeBranchResult> {
    const store = this.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const { forceDeletePreservedBranch } = await import('./runtime-preserved-branch-force-delete')
    return forceDeletePreservedBranch(
      this.targets,
      store,
      worktreeSelector,
      branchName,
      expectedHead,
      hostId,
      (worktreeId, targetHostId) => this.delete(worktreeId, targetHostId),
      cleanupId
    )
  }
}
