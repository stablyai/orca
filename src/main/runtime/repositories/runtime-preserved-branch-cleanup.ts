import { randomUUID } from 'node:crypto'
import type {
  ForceDeleteWorktreeBranchResult,
  RemoveWorktreeResult
} from '#shared/worktree/create-types'
import type { SavedPushTargets } from '#shared/worktree/meta-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  canOfferPreservedBranchCleanup,
  preservedBranchCleanupScopeKey
} from '#shared/git/branches/preserved-branch-cleanup'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PreservedBranchCleanupTarget } from './runtime-preserved-branch-force-delete'

// Keep the original error and its structured refusal through the RPC dispatcher.
export const retiredBranchCleanupErrors = new WeakSet<Error>()

export function rejectRetiredBranchCleanup(error: unknown): never {
  if (error instanceof Error) {
    retiredBranchCleanupErrors.add(error)
  }
  throw error
}

export class RuntimePreservedBranchCleanup {
  private readonly targets = new Map<string, PreservedBranchCleanupTarget>()

  constructor(private readonly getStore: () => RuntimeStore | null) {}

  remember(
    worktreeId: string,
    hostId: ExecutionHostId | undefined,
    result: RemoveWorktreeResult | undefined,
    fallbackHead: string | undefined,
    savedPushTargets: SavedPushTargets | undefined
  ): void {
    if (canOfferPreservedBranchCleanup(result)) {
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
        ...savedPushTargets
      })
      return
    }
    this.delete(worktreeId, hostId)
  }

  delete(worktreeId: string, hostId?: ExecutionHostId): void {
    this.targets.delete(preservedBranchCleanupScopeKey({ worktreeId, hostId }))
  }

  suspend(worktreeId: string, hostId?: ExecutionHostId) {
    const key = preservedBranchCleanupScopeKey({ worktreeId, hostId })
    const target = this.targets.get(key)
    if (!target) {
      return undefined
    }
    // An archive hook can unlist the replacement before Git removal is accepted.
    target.retiring = true
    let retireOnRelease = false
    return {
      drained: target.deleting?.catch(() => {}),
      retire: () => {
        retireOnRelease = true
      },
      onRefusal:
        (checkout: GitWorktreeInfo, read: () => Promise<GitWorktreeInfo[]>) =>
        async (error: unknown): Promise<never> => {
          // A failed hook or stale registration cleanup can still have removed the checkout.
          if (this.targets.get(key) === target) {
            const rows = await read().catch(() => [])
            retireOnRelease = !rows.some(
              (row) =>
                !row.prunable &&
                row.path === checkout.path &&
                row.branch === checkout.branch &&
                row.head === checkout.head
            )
          }
          throw error
        },
      reject: (error: unknown) => {
        if (retireOnRelease || this.targets.get(key) !== target) {
          rejectRetiredBranchCleanup(error)
        }
        throw error
      },
      release: () => {
        if (retireOnRelease && this.targets.get(key) === target) {
          this.targets.delete(key)
        }
        delete target.retiring
      }
    }
  }

  preserveHead(
    result: RemoveWorktreeResult | undefined,
    fallbackHead: string | undefined
  ): RemoveWorktreeResult {
    if (!canOfferPreservedBranchCleanup(result) || result.preservedBranch.head || !fallbackHead) {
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
    return forceDeletePreservedBranch({
      targets: this.targets,
      store,
      worktreeSelector,
      branchName,
      expectedHead,
      hostId,
      deleteTarget: (worktreeId, targetHostId) => this.delete(worktreeId, targetHostId),
      cleanupId
    })
  }
}
