import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../repositories/runtime-remote-fetch-controller'
import type { WorktreeBaseStatusEvent } from '../../../shared/worktree/base-refs/base-ref-drift-types'
import type { GitHubPrStartPoint, GitPushTarget, Worktree } from '../../../shared/worktree/types'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import { OrcaRuntimeWithActivateManagedWorktree } from './startup/workspace-activation'
import { ManagedWorktreeCreation } from './creation/managed-worktree-creation'
import type { RuntimeManagedWorktreeCreateArgs } from './creation/runtime-managed-worktree-create-types'
import { ManagedWorktreeMetadataUpdates } from './metadata/managed-worktree-metadata-updates'
import type { RuntimeGitHubWorktreeBaseArgs } from '../integrations/github/runtime-github-worktree-base'
import type { RuntimeGitLabWorktreeBaseArgs } from '../integrations/gitlab/runtime-gitlab-worktree-base'
import { RuntimeProvisionedWorkspaceAdoption } from './creation/runtime-provisioned-workspace-adoption'
import type { RuntimeProvisionedRootRequest } from './creation/runtime-provisioned-root-adoption'
import { persistRuntimeManagedWorktreeSortOrder } from './metadata/runtime-managed-worktree-metadata'
import { RuntimeWorktreeReviewBase } from './metadata/runtime-worktree-review-base'
import { WORKSPACE_RECORD_DOMAINS } from '../../persistence/profile-save-domains'
import { countUnreadWorkspaces } from './metadata/unread-workspace-count'

function writesWorkspaceRecords(domains: readonly string[] | undefined): boolean {
  return domains === undefined || WORKSPACE_RECORD_DOMAINS.some((d) => domains.includes(d))
}

export abstract class RuntimeWorkspaceMetadata extends OrcaRuntimeWithActivateManagedWorktree {
  private readonly worktreeCreation = new ManagedWorktreeCreation(
    {
      requireStore: () => this.requireStore(),
      resolveRepo: (selector) => this.resolveRepoSelector(selector),
      getLifecycle: () => this.workspaceLifecycle,
      lineage: {
        resolve: (input, childRepo) => this.resolveLineageForWorktreeCreate(input, childRepo),
        record: (worktree, resolution) => this.recordCreatedWorktreeLineage(worktree, resolution)
      },
      noteWorkspaceCreated: (worktree) => this.noteWorkspaceCreated(worktree),
      canShowSetupTerminal: () =>
        this.authoritativeWindowId !== null || Boolean(this.ptyController?.spawn),
      gitOptions: {
        local: (repo) => this.getLocalGitExecutionOptionArgs(repo)[0],
        hostedReview: (repo) => this.getHostedReviewExecutionOptions(repo)
      },
      changes: {
        invalidateWorktrees: () => this.invalidateResolvedWorktreeCache(),
        invalidateScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
        notifyWorktrees: (repoId) => this.notifyWorktreesChanged(repoId),
        emitLifecycle: (event) => this.emitWorktreeLifecycle(event)
      }
    },
    this.startupPlans,
    this.createdWorktreeTerminals,
    this.workspaceNavigation,
    this.remoteFetches
  )

  private readonly metadataUpdates = new ManagedWorktreeMetadataUpdates(
    {
      getStore: () => this.store,
      requireStore: () => this.requireStore(),
      resolveFolderWorkspace: (selector) => this.workspaceSelection.resolveFolder(selector),
      resolveGitTarget: (selector, options) => this.resolveRuntimeGitTarget(selector, options),
      notifyFolderWorkspaceChanged: () => this.notifyFolderWorkspaceChanged()
    },
    {
      resolveWorktree: (selector, options) =>
        this.resolveGitWorktreeSelector(selector, undefined, undefined, options),
      resolveParent: (selector, options) => this.worktreeLineage.resolveParent(selector, options),
      validateParent: (worktree, parent) => this.worktreeLineage.validateParent(worktree, parent),
      readStoreInstallationId: () => this.worktreeLineage.readStoreInstallationId(),
      invalidateResolved: () => this.invalidateResolvedWorktreeCache(),
      invalidateScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
      notifyChanged: (repoId) => this.notifyWorktreesChanged(repoId),
      showWorktree: (selector, hostId, options) =>
        this.showManagedWorktree(selector, hostId, options)
    }
  )

  private readonly reviewBase = new RuntimeWorktreeReviewBase({
    getStore: () => this.store,
    resolveRepoSelector: (selector) => this.resolveRepoSelector(selector)
  })

  private readonly provisionedAdoption = new RuntimeProvisionedWorkspaceAdoption({
    getStore: () => this.store,
    resolveRepoSelector: (selector) => this.resolveRepoSelector(selector),
    resolveLineage: (input, childRepo) => this.resolveLineageForWorktreeCreate(input, childRepo),
    recordLineage: (worktree, resolution) =>
      this.recordCreatedWorktreeLineage(worktree, resolution),
    invalidateScan: (repoId) => {
      this.invalidateResolvedWorktreeCache()
      this.invalidateWorktreeScanCacheForRepo(repoId)
    },
    notifyWorktreesChanged: (repoId) => this.notifyWorktreesChanged(repoId),
    showManagedWorktree: (selector) => this.showManagedWorktree(selector)
  })

  /** Overridden by OrcaRuntimeWithWindowOwnership to place newly created/re-created worktrees before terminals bind. */
  protected async noteWorkspaceCreated(_worktree: Worktree): Promise<void> {}

  createManagedWorktree(args: RuntimeManagedWorktreeCreateArgs): Promise<CreateWorktreeResult> {
    return this.worktreeCreation.create(args)
  }

  updateManagedWorktreeMeta(...args: Parameters<ManagedWorktreeMetadataUpdates['update']>) {
    return this.metadataUpdates.update(...args)
  }

  releaseBotHome(...args: Parameters<ManagedWorktreeMetadataUpdates['releaseBotHome']>) {
    return this.metadataUpdates.releaseBotHome(...args)
  }

  resolveManagedPrBase(
    args: RuntimeGitHubWorktreeBaseArgs
  ): Promise<GitHubPrStartPoint | { error: string }> {
    return this.reviewBase.resolveForPullRequest(args)
  }

  resolveManagedMrBase(
    args: RuntimeGitLabWorktreeBaseArgs
  ): Promise<
    { baseBranch: string; compareBaseRef?: string; pushTarget?: GitPushTarget } | { error: string }
  > {
    return this.reviewBase.resolveForMergeRequest(args)
  }

  adoptManagedProvisionedRoot(
    repoSelector: string,
    request: RuntimeProvisionedRootRequest
  ): Promise<CreateWorktreeResult> {
    return this.provisionedAdoption.adopt(repoSelector, request)
  }

  countUnreadWorkspaces(): number {
    return countUnreadWorkspaces(this.store)
  }

  /** Every unread write (window, phone, CLI, activation) lands in a workspace record; activity stamps that keep the flags are skipped. */
  onUnreadStateWritten(listener: () => void): () => void {
    return (
      this.store?.onStateWritten?.((domains, options) => {
        if (!options?.preservesUnreadState && writesWorkspaceRecords(domains)) {
          listener()
        }
      }) ?? (() => {})
    )
  }

  recordOptimisticReconcileToken(worktreeId: string): string {
    return this.worktreeBaseReconciliation.recordToken(worktreeId)
  }

  clearOptimisticReconcileToken(worktreeId: string): void {
    this.worktreeBaseReconciliation.clearToken(worktreeId)
  }

  emitWorktreeBaseStatus(event: WorktreeBaseStatusEvent): void {
    this.worktreeBaseReconciliation.emitStatus(event)
  }

  async reconcileWorktreeBaseStatus(args: {
    repoId: string
    repoPath: string
    worktreeId: string
    base: RemoteTrackingBase
    branchName: string
    createdBaseSha: string
    token: string
    fetchPromise: Promise<RemoteFetchResult>
  }): Promise<void> {
    await this.worktreeBaseReconciliation.reconcile(args)
  }

  /** Null means unknown HEAD drift and permits dispatch; only confirmed staleness refuses. */
  async probeWorktreeDrift(worktreeSelector: string): Promise<{
    base: string
    behind: number
    recentSubjects: string[]
  } | null> {
    const { probeRuntimeWorktreeDrift } = await import('./metadata/runtime-worktree-drift-probe')
    return probeRuntimeWorktreeDrift({
      selector: worktreeSelector,
      store: this.store ? this.requireStore() : null,
      resolveWorktree: (selector) => this.resolveGitWorktreeSelector(selector),
      resolveRemoteTrackingBase: (repoPath, base, options) =>
        this.remoteFetches.resolveRemoteTrackingBase(repoPath, base, options),
      fetchRemote: (repoPath, remote, options) =>
        this.remoteFetches.fetchRemoteWithCache(repoPath, remote, options)
    })
  }

  persistManagedWorktreeSortOrder(
    orderedIds: string[],
    hostIds?: readonly string[]
  ): { updated: number } {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return persistRuntimeManagedWorktreeSortOrder({
      orderedIds,
      hostIds,
      store: this.store,
      invalidateResolved: () => this.invalidateResolvedWorktreeCache(),
      notifyChanged: (repoId, sortOrders) =>
        this.notifyWorktreesChanged(
          repoId,
          sortOrders
            ? { invalidateGitScans: false, sortOrderOnly: true, sortOrders }
            : { invalidateGitScans: false }
        )
    })
  }
}
