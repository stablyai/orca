import type {
  RemoteFetchResult,
  RemoteTrackingBase
} from '../repositories/runtime-remote-fetch-controller'
import type { WorktreeBaseStatusEvent } from '../../../shared/worktree/base-refs/base-ref-drift-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { MobileDiffReviewMutation } from '../../../shared/file-review/diff-comment-types'
import type {
  GitHubPrStartPoint,
  GitPushTarget,
  WorkspaceBotOwner
} from '../../../shared/worktree/types'
import type { CreateWorktreeResult } from '../../../shared/worktree/create-types'
import { OrcaRuntimeWithCreateManagedWorktree } from './creation/workspace-creation'
import type { RuntimeGitHubWorktreeBaseArgs } from '../integrations/github/runtime-github-worktree-base'
import type { RuntimeGitLabWorktreeBaseArgs } from '../integrations/gitlab/runtime-gitlab-worktree-base'
import { RuntimeProvisionedWorkspaceAdoption } from './creation/runtime-provisioned-workspace-adoption'
import type { RuntimeProvisionedRootRequest } from './creation/runtime-provisioned-root-adoption'
import {
  persistRuntimeManagedWorktreeSortOrder,
  updateRuntimeManagedWorktreeMetadata
} from './metadata/runtime-managed-worktree-metadata'
import { releaseBotHomeOwners } from './metadata/release-bot-home-owners'
import type { CrossStoreParentRef } from '../../../shared/worktree/lineage-types'
import { RuntimeWorktreeReviewBase } from './metadata/runtime-worktree-review-base'
import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { WORKSPACE_RECORD_DOMAINS } from '../../persistence/profile-save-domains'
import { countUnreadWorkspaces } from './metadata/unread-workspace-count'
import { ownsHostReadMarks } from '../../bots/team-share/teammate-rules'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../git/command-runner/git-runtime-options'
import { pushTargetWithLocalBranch } from '../../git/remotes/worktree-push-target-ownership'
import { assertRuntimeReadWslDistroRunning } from '../integrations/git/runtime-wsl-background-read-gate'

function writesWorkspaceRecords(domains: readonly string[] | undefined): boolean {
  return domains === undefined || WORKSPACE_RECORD_DOMAINS.some((d) => domains.includes(d))
}

export abstract class RuntimeWorkspaceMetadata extends OrcaRuntimeWithCreateManagedWorktree {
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

  /** A teammate's write leaves the owner's unread mark (rule 6). */
  async updateManagedWorktreeMeta(
    worktreeSelector: string,
    requested: Omit<Partial<WorktreeMeta>, 'pushTarget'> & {
      pushTarget?: GitPushTarget | null
      /** Paired Hand to bot owner stamp; verified against this store's installationId. */
      handedOverBotOwner?: WorkspaceBotOwner
      lineage?: {
        parentWorktree?: string
        matchFolderWorkspaces?: boolean
        crossStoreParent?: CrossStoreParentRef
        crossStoreParentIsBotHome?: true
        noParent?: boolean
      }
    } & MobileDiffReviewMutation,
    writer: RpcCallerScope | undefined,
    options?: { beforeCommit?: () => void; afterCommit?: () => void }
  ) {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    // A teammate cannot mark notes as the host's AI findings or strip that mark from them.
    const updates = ownsHostReadMarks(writer)
      ? requested
      : {
          ...requested,
          isUnread: undefined,
          ...(requested.diffComments ? { keepStoredReviewTags: true as const } : {})
        }
    // A folder workspace takes its workspace link and its read state; other fields stay git-only as before.
    const { lineage, handedOverBotOwner, ...rest } = updates
    const { isUnread, ...gitOnly } = rest
    const folder =
      (lineage?.noParent === true || handedOverBotOwner !== undefined || isUnread !== undefined) &&
      Object.values(gitOnly).every((value) => value === undefined)
        ? this.resolveFolderWorkspaceSelector(worktreeSelector)
        : null
    if (folder) {
      if (isUnread !== undefined) {
        this.store.updateFolderWorkspace?.(folder.id, { isUnread })
      }
      if (lineage?.noParent === true) {
        const folderKey = folderWorkspaceKey(folder.id)
        this.store.removeWorkspaceLineage?.((link) => link.childWorkspaceKey === folderKey)
        this.store.removeCrossStoreWorkspaceLineage?.(
          (link) => link.childWorkspaceKey === folderKey
        )
        if (!handedOverBotOwner) {
          this.store.updateFolderWorkspace?.(folder.id, { botOwner: undefined })
        }
      }
      if (handedOverBotOwner) {
        this.store.updateFolderWorkspace?.(folder.id, {
          botOwner: {
            installationId: handedOverBotOwner.installationId,
            botId: handedOverBotOwner.botId,
            how: 'handed-over'
          }
        })
      }
      this.invalidateResolvedWorktreeCache()
      this.notifyFolderWorkspaceChanged()
      return this.showManagedWorktree(worktreeSelector)
    }
    let nextUpdates = updates
    if (updates.pushTarget && !updates.pushTarget.localBranchName) {
      const target = await this.resolveRuntimeGitTarget(worktreeSelector).catch(() => null)
      const branch =
        target?.executionHostId === LOCAL_EXECUTION_HOST_ID
          ? await assertRuntimeReadWslDistroRunning(target, target.localGitOptions?.wslDistro)
              .then(() =>
                getGitCurrentBranchName((args) =>
                  gitExecFileAsync(
                    args,
                    gitReadOptionsForWorktree(target.worktree.path, target.localGitOptions)
                  )
                )
              )
              .catch(() => null)
          : (target?.worktree.branch ?? null)
      if (branch) {
        nextUpdates = {
          ...updates,
          pushTarget: pushTargetWithLocalBranch(updates.pushTarget, branch)
        }
      }
    }
    return updateRuntimeManagedWorktreeMetadata({
      selector: worktreeSelector,
      updates: nextUpdates,
      store: this.store,
      ...(options?.beforeCommit ? { beforeCommit: options.beforeCommit } : {}),
      ...(options?.afterCommit ? { afterCommit: options.afterCommit } : {}),
      ports: {
        resolveWorktree: (selector) => this.resolveGitWorktreeSelector(selector),
        resolveParent: (selector, options) => this.worktreeLineage.resolveParent(selector, options),
        validateParent: (worktree, parent) => this.worktreeLineage.validateParent(worktree, parent),
        readStoreInstallationId: () => this.worktreeLineage.readStoreInstallationId(),
        invalidateResolved: () => this.invalidateResolvedWorktreeCache(),
        invalidateScan: (repoId) => this.invalidateWorktreeScanCacheForRepo(repoId),
        notifyChanged: (repoId) => this.notifyWorktreesChanged(repoId),
        showWorktree: (selector) => this.showManagedWorktree(selector)
      }
    })
  }

  /** Drops every link and releases durable botOwner stamps under a deleted bot's home on this host. */
  releaseBotHome(
    botHomeKey: WorkspaceKey,
    homeInstallationId?: string,
    botId?: string,
    options?: { remote?: boolean }
  ): { released: number } {
    const store = this.requireStore()
    const releasedLineage = [
      ...(store.removeWorkspaceLineage?.((lineage) => lineage.parentWorkspaceKey === botHomeKey) ??
        []),
      ...(homeInstallationId
        ? (store.removeCrossStoreWorkspaceLineage?.(
            ({ parent }) =>
              parent.workspaceKey === botHomeKey && parent.installationId === homeInstallationId
          ) ?? [])
        : [])
    ]
    const releasedKeys = new Set<string>(releasedLineage)
    for (const key of releaseBotHomeOwners({
      store,
      homeInstallationId,
      botId,
      remote: options?.remote
    })) {
      releasedKeys.add(key)
    }
    if (releasedKeys.size === 0) {
      return { released: 0 }
    }
    this.invalidateResolvedWorktreeCache()
    this.notifyFolderWorkspaceChanged()
    const repoIds = new Set(
      [...releasedKeys].flatMap((key) => {
        const parsed = parseWorkspaceKey(key)
        return parsed?.type === 'worktree' ? [getRepoIdFromWorktreeId(parsed.worktreeId)] : []
      })
    )
    for (const repoId of repoIds) {
      this.notifyWorktreesChanged(repoId)
    }
    return { released: releasedKeys.size }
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
