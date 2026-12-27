import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import {
  keptCheckoutCertainty,
  type RemoveWorktreeResult,
  type SetupDecision
} from '../../../../shared/worktree/create-types'
import { splitWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import { invalidateAuthorizedRootsCacheForRepo } from '../../../workspaces/authorized-roots/registered-worktree-roots-scoped-invalidation'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { assertWslMoveRepoWritable } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { findPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { withProjectWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'
import {
  getExplicitWorktreeIdSelector,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import {
  createdWorktreeLifecycleIdentity,
  type RuntimeWorktreeLifecycleEvent
} from '../lifecycle/worktree-lifecycle-event'
import type { UnattendedSetupTrustContext } from '../../../workspace-hooks/effective-hook-config'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../catalog/workspace-selector-candidates'

export type ArchiveManagedWorktreeResult = {
  worktreeId: string
  path: string
  branch: string
  warning?: string
}

export type RestoreArchivedWorktreeResult = {
  worktree: Worktree
  warning?: string
}

export type ArchiveManagedWorktreeOptions = Pick<
  RemoveManagedWorktreeOptions,
  'hostId' | 'resolvedTarget' | 'beforePtyStop'
>

export type RestoreArchivedWorktreeOptions = { hostId?: string; setupDecision?: SetupDecision }

export type RuntimeWorkspaceArchiveHost = {
  requireStore(): RuntimeStore
  resolveRemovalTarget(
    selector: string,
    requiredHostId?: ExecutionHostId
  ): Promise<RuntimeWorktreeRemovalTarget>
  removeManagedWorktree(
    selector: string,
    options: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult & { warning?: string }>
  getLocalGitExecutionOptionArgs(repo: Repo): [] | [LocalProjectGhExecOptions]
  readSetupTrust(): UnattendedSetupTrustContext | undefined
  invalidateScan(repoId: string): void
  notifyWorktreesChanged(repoId: string): void
  showManagedWorktree(selector: string, hostId: ExecutionHostId): Promise<Worktree>
  emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void
}

export class RuntimeWorkspaceArchive {
  // The lifecycle queue is off in some builds; archive and restore of one workspace must never overlap.
  private readonly archiveOperations = new Set<string>()

  constructor(private readonly host: RuntimeWorkspaceArchiveHost) {}

  private async exclusiveArchiveOperation<T>(
    worktreeId: string,
    run: () => Promise<T>
  ): Promise<T> {
    const key = worktreeIdentityKey(worktreeId)
    if (this.archiveOperations.has(key)) {
      throw new Error('This workspace is already being archived or restored.')
    }
    this.archiveOperations.add(key)
    try {
      return await run()
    } finally {
      this.archiveOperations.delete(key)
    }
  }

  /** Delete the checkout through the normal removal refusals, keeping the branch and every workspace record. */
  async archive(
    worktreeSelector: string,
    options: ArchiveManagedWorktreeOptions = {}
  ): Promise<ArchiveManagedWorktreeResult> {
    const store = this.host.requireStore()
    const requiredHostId = parseExecutionHostId(options.hostId)?.id
    const target =
      options.resolvedTarget ??
      (await this.host.resolveRemovalTarget(worktreeSelector, requiredHostId))
    return this.exclusiveArchiveOperation(target.id, async () => {
      const {
        markWorktreeCheckoutArchived,
        resolveArchivableCheckout,
        unmarkArchiveIfCheckoutRemains
      } = await import('./workspace-archive-checkout')
      const { hostId } = await resolveArchivableCheckout(store, target, requiredHostId)
      let warning: string | undefined
      let keptOutcome = false
      let marked = false
      try {
        const removal = await this.host.removeManagedWorktree(`id:${target.id}`, {
          archive: {
            markArchived: (worktree) =>
              markWorktreeCheckoutArchived(
                store,
                target.id,
                hostId,
                worktree,
                options.beforePtyStop,
                () => {
                  marked = true
                }
              )
          },
          runHooks: true,
          deleteBranch: false,
          waitForBackgroundRemoval: true,
          resolvedTarget: target,
          ...(options.hostId ? { hostId: options.hostId } : {}),
          beforePtyStop: options.beforePtyStop
        })
        if (removal.replacementCheckoutAtPath) {
          keptOutcome = true
          throw new Error(
            keptCheckoutCertainty(removal) === 'unconfirmed'
              ? "Couldn't check with Git, so archiving didn't finish."
              : 'A replacement checkout appeared at this path, so the workspace was not archived.'
          )
        }
        warning = removal.warning
      } catch (error) {
        // A kept outcome means the archive didn't finish; roll back regardless of certainty.
        if (marked) {
          await unmarkArchiveIfCheckoutRemains(store, target, hostId, {
            recheck: options.beforePtyStop,
            checkoutKnownPresent: keptOutcome
          })
        }
        throw error
      }
      const archived = readWorktreeMetaForHost(store, target.id, hostId)?.archivedCheckout
      if (!archived) {
        // A plain delete that started first took the workspace; nothing was kept.
        throw new Error('This workspace was deleted instead of archived.')
      }
      return {
        worktreeId: target.id,
        path: target.path,
        branch: archived.branch,
        ...(warning ? { warning } : {})
      }
    })
  }

  /** Recreate an archived workspace's checkout at its old path from its kept branch. */
  async restore(
    worktreeSelector: string,
    options: RestoreArchivedWorktreeOptions = {}
  ): Promise<RestoreArchivedWorktreeResult> {
    const worktreeId = getExplicitWorktreeIdSelector(worktreeSelector) ?? worktreeSelector
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    return this.exclusiveArchiveOperation(worktreeId, () =>
      this.restoreArchivedCheckout(worktreeId, parsed.repoId, parsed.worktreePath, options)
    )
  }

  private async restoreArchivedCheckout(
    worktreeId: string,
    repoId: string,
    path: string,
    options: RestoreArchivedWorktreeOptions
  ): Promise<RestoreArchivedWorktreeResult> {
    const store = this.host.requireStore()
    const [
      { resolveWorktreeRemovalRepoOwner },
      { resolveWorktreeRemovalRoute },
      { recreateArchivedCheckout },
      { prepareRuntimeLocalWorktreeSetup }
    ] = await Promise.all([
      import('../../../workspaces/removal/worktree-removal-repo-owner'),
      import('../../../workspaces/removal/worktree-removal-execution-host-route'),
      import('./workspace-archive-checkout'),
      import('../creation/runtime-local-worktree-setup')
    ])
    const owner = resolveWorktreeRemovalRepoOwner(
      store,
      repoId,
      parseExecutionHostId(options.hostId)?.id
    )
    if (owner.kind !== 'resolved' || isFolderRepo(owner.repo)) {
      throw new Error('This workspace is not archived in a tracked Git project.')
    }
    const repo = owner.repo
    const hostId = getRepoExecutionHostId(repo)
    const archived = readWorktreeMetaForHost(store, worktreeId, hostId)?.archivedCheckout
    if (!archived) {
      throw new Error('This workspace is not archived.')
    }
    // The owning host restores; a client never recreates another host's checkout.
    resolveWorktreeRemovalRoute(hostId)
    assertWslMoveRepoWritable(store, repo)
    // A removal still deleting this checkout would purge the row once the mark is cleared.
    if (findPendingWorktreeRemovalConflict(repo.path, { worktreePath: path })) {
      throw new Error('This workspace is still being archived or deleted.')
    }
    // The create fence keeps the project from being removed while its checkout comes back.
    const warning = await withProjectWorktreeCreate(repo, async () => {
      const { includeCopyWarning } = await recreateArchivedCheckout(
        store,
        repo,
        worktreeId,
        path,
        archived.branch
      )
      // Fresh activity so an inactive-workspace rule doesn't archive it again right away.
      store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId }), {
        isArchived: false,
        archivedCheckout: undefined,
        lastActivityAt: Date.now()
      })
      // Archive ran the teardown hook, so setup runs on every restore; no terminal here, so in-process.
      const setup = await prepareRuntimeLocalWorktreeSetup({
        request: options.setupDecision ? { setupDecision: options.setupDecision } : {},
        repo,
        worktreePath: path,
        settings: store.getSettings(),
        runtimeTarget: this.host.getLocalGitExecutionOptionArgs(repo)[0],
        shouldUseSetupRunner: false,
        trust: this.host.readSetupTrust(),
        warning: includeCopyWarning
      })
      return setup.warning
    })
    this.host.invalidateScan(repo.id)
    invalidateAuthorizedRootsCacheForRepo(store, repo)
    this.host.notifyWorktreesChanged(repo.id)
    const worktree = await this.host.showManagedWorktree(`id:${worktreeId}`, hostId)
    this.host.emitWorktreeLifecycle({
      kind: 'created',
      worktreeId,
      path: worktree.path,
      branch: worktree.branch,
      ...createdWorktreeLifecycleIdentity(worktree)
    })
    return { worktree, ...(warning ? { warning } : {}) }
  }
}
