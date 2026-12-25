import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import {
  adoptRuntimeProvisionedRoot,
  readLocalSparseCheckoutEnabled,
  type RuntimeProvisionedRootRequest
} from './runtime-provisioned-root-adoption'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type {
  WorktreeLineageInput,
  WorktreeLineageResolution
} from '../lineage/runtime-worktree-lineage-resolution'
import type { recordCreatedWorktreeLineage } from '../lineage/runtime-worktree-lineage-recording'

export type RuntimeProvisionedWorkspaceAdoptionHost = {
  getStore(): RuntimeStore | null
  resolveRepoSelector(selector: string): Promise<Repo>
  resolveLineage(input: WorktreeLineageInput, childRepo: Repo): Promise<WorktreeLineageResolution>
  recordLineage(
    worktree: Pick<Worktree, 'id' | 'instanceId'>,
    resolution: WorktreeLineageResolution
  ): ReturnType<typeof recordCreatedWorktreeLineage>
  invalidateScan(repoId: string): void
  notifyWorktreesChanged(repoId: string): void
  showManagedWorktree(selector: string): Promise<CreateWorktreeResult['worktree']>
}

export class RuntimeProvisionedWorkspaceAdoption {
  constructor(private readonly host: RuntimeProvisionedWorkspaceAdoptionHost) {}

  async adopt(
    repoSelector: string,
    request: RuntimeProvisionedRootRequest
  ): Promise<CreateWorktreeResult> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    // Parent and note-task inference resolve before adoption, as a create resolves them before checkout.
    const lineageResolution =
      request.parentWorkspace || request.crossStoreParent || request.comment
        ? await this.host.resolveLineage(
            {
              parentWorkspace: request.parentWorkspace,
              // App-picked parents are manual; older clients send no origin for parentWorkspace.
              ...(request.parentWorkspace || request.parentWorkspaceOrigin
                ? { parentWorkspaceOrigin: 'manual' as const }
                : {}),
              crossStoreParent: request.crossStoreParent,
              crossStoreParentInferredFrom: request.crossStoreParentInferredFrom,
              comment: request.comment
            },
            await this.host.resolveRepoSelector(repoSelector)
          )
        : undefined
    const adopted = await adoptRuntimeProvisionedRoot(repoSelector, request, {
      store,
      resolveRepo: (selector) => this.host.resolveRepoSelector(selector),
      listWorktrees: (repoPath) => listWorktreesStrict(repoPath),
      isSparseCheckoutEnabled: readLocalSparseCheckoutEnabled,
      invalidateScan: (repoId) => this.host.invalidateScan(repoId),
      notifyChanged: (repoId) => this.host.notifyWorktreesChanged(repoId),
      showWorktree: (selector) => this.host.showManagedWorktree(selector)
    })
    if (!lineageResolution) {
      return adopted
    }
    const { warnings, ...recorded } = this.host.recordLineage(adopted.worktree, lineageResolution)
    return { ...adopted, ...recorded, ...(warnings.length > 0 ? { warnings } : {}) }
  }
}
