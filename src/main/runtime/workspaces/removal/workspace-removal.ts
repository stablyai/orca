import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { RuntimeWorkspaceMetadata } from '../workspace-metadata'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import {
  getRuntimeWorktreeRemovalOptionsKey,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { withWorktreeSpan } from '../../../observability/instrumentation'
import {
  assertWslMoveWorkspaceWritable,
  isWslMoveSourceHost
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'

export abstract class OrcaRuntimeWithRemoveManagedWorktree extends RuntimeWorkspaceMetadata {
  abstract removeWorktreeMetadataAndHistory(
    store: RuntimeStore,
    worktreeId: string,
    hostId?: ExecutionHostId
  ): Promise<void>
  protected abstract resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId
  ): Promise<RuntimeWorktreeRemovalTarget>
  protected abstract joinPendingWorktreeRemoval(
    worktreeId: string,
    options: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult> | undefined
  protected abstract purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): Promise<void>
  protected abstract retryFailedRemoval(
    route: { kind: string },
    target: { id: string; path: string },
    registeredWorktrees: readonly GitWorktreeInfo[],
    options: RemoveManagedWorktreeOptions,
    localOptions: LocalProjectWorktreeGitOptions
  ): Promise<boolean>

  async removeManagedWorktree(
    worktreeSelector: string,
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const {
      force = false,
      runHooks = false,
      allowUnverifiedPtyStop = false,
      allowFailedArchiveHook = false,
      hostId
    } = options
    const store = this.requireStore()
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    const removalTarget = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    const [mods, { removeOrphanOrFolderWorktree }] = await Promise.all([
      import('./workspace-removal-modules'),
      import('./workspace-registration-removal')
    ])
    // The repo row names the host; a caller may omit hostId for a worktree on another host.
    const fenceOwner = mods.resolveWorktreeRemovalRepoOwner(
      store,
      removalTarget.repoId,
      cleanupHostId
    )
    const fenceHostId =
      fenceOwner.kind === 'resolved' ? getRepoExecutionHostId(fenceOwner.repo) : cleanupHostId
    if (isWslMoveSourceHost(fenceHostId)) {
      assertWslMoveWorkspaceWritable(store, removalTarget.id)
    }
    // Why: a retry or a second client asking while Git still deletes joins that removal.
    const pending = this.joinPendingWorktreeRemoval(removalTarget.id, options)
    if (pending) {
      await mods.waitForWorktreeRemovalAcceptance(removalTarget.id, cleanupHostId)
      return options.waitForBackgroundRemoval ? await pending : { removing: true }
    }
    // Identity read now: the purge drops the row before listeners hear `removed`.
    const removed = {
      kind: 'removed' as const,
      worktreeId: removalTarget.id,
      path: removalTarget.path,
      ...worktreeHostIdentity(store, removalTarget.id, fenceHostId)
    }
    const emitRemoved = (): void => this.emitWorktreeLifecycle(removed)
    const cleanupScopeKey = preservedBranchCleanupScopeKey({
      worktreeId: removalTarget.id,
      hostId: cleanupHostId
    })
    const optionsKey = getRuntimeWorktreeRemovalOptionsKey(options)
    const inFlightRemoval = this.removeManagedWorktreeInFlight.get(
      cleanupScopeKey,
      removalTarget.id,
      optionsKey
    )
    if (inFlightRemoval) {
      return options.waitForBackgroundRemoval
        ? mods.finishAcceptedWorktreeRemoval(await inFlightRemoval, removalTarget.id, cleanupHostId)
        : inFlightRemoval
    }
    const removal = (async (): Promise<RemoveWorktreeResult & { warning?: string }> => {
      return withWorktreeSpan({ stage: 'remove', path: removalTarget.path }, async () => {
        const repoOwner = mods.resolveWorktreeRemovalRepoOwner(
          store,
          removalTarget.repoId,
          cleanupHostId
        )
        if (repoOwner.kind === 'ambiguous') {
          throw new Error(
            `Workspace identity is ambiguous across hosts: ${removalTarget.id}. Retry with an explicit host.`
          )
        }
        const repo = repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
        const removalHostId = repo ? (cleanupHostId ?? getRepoExecutionHostId(repo)) : cleanupHostId
        const purgeRemovedWorktree = (): Promise<void> =>
          this.purgeRemovedWorktree(store, removalTarget.id, removalTarget.repoId, removalHostId)
        const orphanOrFolderResult = await removeOrphanOrFolderWorktree({
          runtime: this,
          store,
          removalTarget,
          cleanupHostId,
          removalHostId,
          repo,
          force,
          archive: { runHooks, allowFailedArchiveHook }
        })
        if (orphanOrFolderResult) {
          return orphanOrFolderResult
        }
        // Use one host for list/prune/delete; executionHostId-only SSH rows must never fall back to this client. Missing/folder repos returned earlier.
        const route = mods.resolveWorktreeRemovalRoute(removalHostId!)
        const localRepo = repo!
        return mods.runSerializedRuntimeRemovalAcceptance(
          localRepo.path,
          removalTarget.id,
          options.deleteBranch,
          async () => {
            const { localWorktreeGitOptions: localOptions, registeredWorktrees } =
              await mods.listWorktreesOnRemovalRoute(route, localRepo, store)
            const removedMeta = mods.resolveWorktreeRemovalMetadata(
              store,
              removalTarget.repoId,
              removalTarget.id,
              removalHostId!
            )
            const removedPushTarget = removedMeta?.pushTarget ?? removalTarget.pushTarget
            const { worktree: registeredWorktree, unlocked: releasedDiedAddLock } =
              await mods.findRegisteredWorktreeReleasingDiedAddLock(
                localRepo.path,
                removalTarget.path,
                registeredWorktrees,
                mods.resolveWorktreeRemovalHome(route),
                localOptions
              )
            if (
              await this.retryFailedRemoval(
                route,
                removalTarget,
                registeredWorktrees,
                options,
                localOptions
              )
            ) {
              return { removing: true }
            }
            await mods.authorizeUnregisteredWindowsRemoval(
              !!registeredWorktree,
              localRepo.path,
              removalTarget.path,
              force,
              localOptions,
              Boolean(removedMeta)
            )
            if (!registeredWorktree) {
              return mods.removeRuntimeUnregisteredWorktree({
                repo: localRepo,
                target: removalTarget,
                registeredWorktrees,
                removedMeta,
                removedPushTarget,
                force,
                allowUnverifiedPtyStop,
                route,
                localOptions,
                store,
                acquireWatcherRemoval: this.acquireFileWatcherRemoval,
                stopPtys: (worktreeId, allowUnverifiedStop) =>
                  this.stopPtysForDestructiveWorktreeRemoval(worktreeId, { allowUnverifiedStop }),
                finishRemoval: async () => {
                  this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
                  await purgeRemovedWorktree()
                  this.notifyWorktreesChanged(localRepo.id)
                }
              })
            }
            const deleteBranch =
              options.deleteBranch ?? removedMeta?.preserveBranchOnDelete !== true
            if (
              await mods.isStaleLocalWorktreeRegistration(
                registeredWorktree,
                force,
                removedMeta,
                localOptions
              )
            ) {
              const removalResult = await mods.removeStaleLocalWorktreeRegistration({
                canonicalWorktreePath: registeredWorktree.path,
                repoPath: localRepo.path,
                localWorktreeGitOptions: localOptions,
                registeredWorktree,
                deleteBranch
              })
              await mods.cleanupUnusedWorktreePushTargetRemote(
                localRepo.path,
                removalTarget.id,
                removedPushTarget,
                store,
                localOptions
              )
              this.preservedBranchCleanup.remember(
                removalTarget.id,
                cleanupHostId,
                removalResult,
                registeredWorktree.head,
                removedPushTarget
              )
              mods.clearFailedWorktreeRemovalRecord(removalTarget.id)
              await purgeRemovedWorktree()
              this.notifyWorktreesChanged(localRepo.id)
              return removalResult ?? {}
            }
            return mods.acceptRuntimeRegisteredLocalWorktreeRemoval({
              repo: localRepo,
              target: removalTarget,
              registeredWorktree,
              prelistedWorktrees: releasedDiedAddLock ? undefined : registeredWorktrees,
              removedPushTarget,
              store,
              localOptions,
              hasLocalOptions: Object.keys(localOptions).length > 0,
              force,
              runHooks,
              allowFailedArchiveHook,
              allowUnverifiedPtyStop,
              deleteBranch,
              isArchive: Boolean(options.archive),
              requestedDeleteBranch: options.deleteBranch,
              acquireWatcherRemoval: this.acquireFileWatcherRemoval,
              stopPtys: () =>
                this.stopPtysForDestructiveWorktreeRemoval(removalTarget.id, {
                  allowUnverifiedStop: allowUnverifiedPtyStop
                }),
              beforeCheckoutDelete: mods.archiveMarkStep(
                options,
                store,
                removalTarget.id,
                removalHostId!
              ),
              closeWatchers: (path) => this.closeFileWatchersForRemoval(path),
              preserveBranchHead: (result, fallbackHead) =>
                this.preservedBranchCleanup.preserveHead(result, fallbackHead),
              finishRemoval: async (result, rememberBranch, fallbackHead) => {
                if (rememberBranch) {
                  this.preservedBranchCleanup.remember(
                    removalTarget.id,
                    cleanupHostId,
                    result,
                    fallbackHead,
                    removedPushTarget
                  )
                } else {
                  this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
                }
                await purgeRemovedWorktree()
              },
              onRemoved: emitRemoved,
              publish: () => this.publishWorktreeRemovalChange(localRepo.id)
            })
          }
        )
      })
    })()
    this.removeManagedWorktreeInFlight.track(cleanupScopeKey, optionsKey, removal)
    try {
      const accepted = await removal
      // A background removal emits this when Git finishes instead.
      if (!accepted.removing && !accepted.replacementCheckoutAtPath) {
        emitRemoved()
      }
      if (!options.waitForBackgroundRemoval) {
        return accepted
      }
      // oxlint-disable-next-line typescript/return-await -- the in-flight entry covers acceptance only, not the background wait
      return mods.finishAcceptedWorktreeRemoval(accepted, removalTarget.id, cleanupHostId)
    } finally {
      this.removeManagedWorktreeInFlight.release(cleanupScopeKey, removal)
    }
  }
}
