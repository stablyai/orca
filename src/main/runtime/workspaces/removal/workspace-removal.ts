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
import { rejectRetiredBranchCleanup } from '../../repositories/runtime-preserved-branch-cleanup'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import {
  getRuntimeWorktreeRemovalOptionsKey,
  localRemovalBranchPolicy,
  worktreeRemovalTargetHost,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../catalog/runtime-worktree-selection'
import { withWorktreeSpan } from '../../../observability/instrumentation'
import {
  assertWslMoveWorkspaceWritable,
  isWslMoveSourceHost
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import { removedWorktreeLifecycleEvent } from '../lifecycle/worktree-lifecycle-event'
import type { ResolveWorktreeRemovalTargetOptions } from './runtime-worktree-removal-target'

export abstract class OrcaRuntimeWithRemoveManagedWorktree extends RuntimeWorkspaceMetadata {
  abstract removeWorktreeMetadataAndHistory(
    store: RuntimeStore,
    worktreeId: string,
    hostId?: ExecutionHostId
  ): Promise<void>
  abstract resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId,
    options?: ResolveWorktreeRemovalTargetOptions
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
    const { force = false, runHooks = false, allowUnverifiedPtyStop = false } = options
    const removalPolicy = { force, allowUnverifiedPtyStop }
    const allowFailedArchiveHook = options.allowFailedArchiveHook ?? false
    const store = this.requireStore()
    const requestedHostId = parseExecutionHostId(options.hostId)?.id
    const removalTarget =
      options.resolvedTarget ??
      (await this.resolveWorktreeRemovalTarget(worktreeSelector, requestedHostId))
    const targetHostId = worktreeRemovalTargetHost(removalTarget, requestedHostId)
    const [mods, { removeOrphanOrFolderWorktree }, { removeRuntimeRegisteredLocalWorktree }] =
      await Promise.all([
        import('./workspace-removal-modules'),
        import('./workspace-registration-removal'),
        import('./runtime-registered-local-worktree-removal')
      ])
    // The repo row names the host; a caller may omit hostId for a worktree on another host.
    const repoOwner =
      removalTarget.owner ??
      mods.resolveWorktreeRemovalRepoOwner(store, removalTarget.repoId, targetHostId)
    const repo = repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
    const fenceHostId = repo ? getRepoExecutionHostId(repo) : targetHostId
    const cleanupHostId = requestedHostId ?? (repo && fenceHostId)
    if (isWslMoveSourceHost(fenceHostId)) {
      assertWslMoveWorkspaceWritable(store, removalTarget.id)
    }
    // Why: a retry or a second client asking while Git still deletes joins that removal.
    const wait = options.waitForBackgroundRemoval
    const pending = this.joinPendingWorktreeRemoval(removalTarget.id, options)
    if (pending) {
      await mods.waitForWorktreeRemovalAcceptance(removalTarget.id, cleanupHostId)
      return wait ? pending.catch(rejectRetiredBranchCleanup) : { removing: true }
    }
    // Identity read now: the purge drops the row before listeners hear `removed`.
    const removed = removedWorktreeLifecycleEvent(
      removalTarget,
      worktreeHostIdentity(store, removalTarget.id, fenceHostId),
      repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
    )
    const emitRemoved = (): void => this.emitWorktreeLifecycle(removed)
    const scope = { worktreeId: removed.worktreeId, hostId: removed.hostId ?? 'local' } as const
    const scopeKey = preservedBranchCleanupScopeKey(scope)
    const key = options.beforeCallerStop ? null : getRuntimeWorktreeRemovalOptionsKey(options)
    const finish = (accepted: RemoveWorktreeResult) =>
      mods
        .finishAcceptedWorktreeRemoval(accepted, removalTarget.id, cleanupHostId)
        .catch(rejectRetiredBranchCleanup)
    const inFlightRemoval = this.removeManagedWorktreeInFlight.get(scopeKey, removalTarget.id, key)
    if (inFlightRemoval) {
      return wait ? finish(await inFlightRemoval) : inFlightRemoval
    }
    const branches = this.preservedBranchCleanup
    const cleanup = branches.suspend(scope.worktreeId, scope.hostId)
    const removal = (async (): Promise<RemoveWorktreeResult & { warning?: string }> =>
      withWorktreeSpan({ stage: 'remove', path: removalTarget.path }, async () => {
        if (repoOwner.kind === 'ambiguous') {
          throw new Error(
            `Workspace identity is ambiguous across hosts: ${removalTarget.id}. Retry with an explicit host.`
          )
        }
        await cleanup?.drained
        mods.assertRuntimeWorktreeRemovalRepoUnchanged(store, removalTarget)
        this.assertNoLiveChildWorker(removalTarget.id, cleanupHostId)
        const purgeRemovedWorktree = (): Promise<void> =>
          this.purgeRemovedWorktree(store, removalTarget.id, removalTarget.repoId, cleanupHostId)
        const stopPtys = this.removalPtyStop(removalTarget.id, options)
        const orphanOrFolderResult = await removeOrphanOrFolderWorktree({
          runtime: this,
          store,
          removalTarget,
          cleanupHostId,
          removalHostId: cleanupHostId,
          repo,
          ...removalPolicy,
          archive: { runHooks, allowFailedArchiveHook },
          beforeCallerStop: options.beforeCallerStop
        })
        if (orphanOrFolderResult) {
          return orphanOrFolderResult
        }
        // Use one host for list/prune/delete; executionHostId-only SSH rows must never fall back to this client. Missing/folder repos returned earlier.
        const route = mods.resolveWorktreeRemovalRoute(cleanupHostId!)
        const { localWorktreeGitOptions, registeredWorktrees } =
          await mods.listWorktreesOnRemovalRoute(route, repo!, this.requireStore())
        const removedMeta = mods.resolveWorktreeRemovalMetadata(
          store,
          removalTarget.repoId,
          removalTarget.id,
          cleanupHostId!,
          repoOwner.kind === 'resolved' ? repoOwner.ownerCount : undefined
        )
        const removedPushTarget = removedMeta?.pushTarget ?? removalTarget.pushTarget
        const registeredWorktree = await mods.findRegisteredWorktreeReleasingDiedAddLock(
          repo!.path,
          removalTarget.path,
          registeredWorktrees,
          mods.resolveWorktreeRemovalHome(route),
          localWorktreeGitOptions
        )
        if (!registeredWorktree && !mods.failedWorktreeRemovals.get(removalTarget.id)?.trashPath) {
          await mods.assertRuntimeWorktreeRemovalTargetUnchanged(store, removalTarget)
        }
        if (
          options.requireMissingCheckout === true &&
          (await mods.readCheckoutRootState(removalTarget.path, localWorktreeGitOptions)).kind !==
            'absent'
        ) {
          return { replacementCheckoutAtPath: true }
        }
        if (
          await this.retryFailedRemoval(
            route,
            removalTarget,
            registeredWorktrees,
            options,
            localWorktreeGitOptions
          )
        ) {
          return { removing: true }
        }
        await mods.authorizeUnregisteredWindowsRemoval(
          !!registeredWorktree,
          repo!.path,
          removalTarget.path,
          force,
          localWorktreeGitOptions,
          Boolean(removedMeta)
        )
        if (!registeredWorktree) {
          return mods.removeRuntimeUnregisteredWorktree({
            repo: repo!,
            target: removalTarget,
            registeredWorktrees,
            removedMeta,
            removedPushTarget,
            ...removalPolicy,
            requireMissingCheckout: options.requireMissingCheckout,
            route,
            localOptions: localWorktreeGitOptions,
            store,
            acquireWatcherRemoval: this.acquireFileWatcherRemoval,
            retirePreservedBranch: cleanup?.retire,
            stopPtys,
            finishRemoval: async () => {
              this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
              await purgeRemovedWorktree()
              this.notifyWorktreesChanged(repo!.id)
            }
          })
        }
        const remember = (result: RemoveWorktreeResult | undefined, head?: string) =>
          branches.remember(removalTarget.id, cleanupHostId, result, head, removedPushTarget)
        const deleteBranch = options.deleteBranch ?? removedMeta?.preserveBranchOnDelete !== true
        const verifyRefusal = cleanup?.onRefusal(registeredWorktree, async () => {
          const { registeredWorktrees: rows, localWorktreeGitOptions: git } =
            await mods.listWorktreesOnRemovalRoute(route, repo!, store)
          // A locked worktree stays registered even when its directory has disappeared.
          const root = await mods.readCheckoutRootState(removalTarget.path, git)
          return root.kind === 'directory' ? rows : []
        })
        const stale = mods.tryRemoveRuntimeStaleWorktreeRegistration({
          store,
          repo: repo!,
          removalTarget,
          registeredWorktree,
          removedMeta,
          localWorktreeGitOptions,
          removedPushTarget,
          removalHostId: cleanupHostId!,
          deleteBranch,
          ...removalPolicy,
          isArchive: Boolean(options.archive),
          requireMissingCheckout: options.requireMissingCheckout,
          acquireWatcherRemoval: this.acquireFileWatcherRemoval,
          // Git prunes a missing checkout's registration before this teardown; a veto there would strand it.
          stopPtys: options.requireMissingCheckout
            ? this.removalPtyStop(removalTarget.id, { ...options, beforePtyStop: undefined })
            : stopPtys,
          retirePreservedBranch: cleanup?.retire,
          rememberPreservedBranch: (result) => remember(result, registeredWorktree.head),
          purgeRemovedWorktree,
          notifyWorktreesChanged: () => this.notifyWorktreesChanged(repo!.id)
        })
        const staleResult = await stale.catch(verifyRefusal)
        if (staleResult) {
          return staleResult
        }
        // Reuse the initial listing only when zero async I/O or Git mutations ran before acceptance.
        const canReusePrelisted =
          registeredWorktrees.includes(registeredWorktree) &&
          registeredWorktree.prunable !== true &&
          !(force && process.platform === 'win32') &&
          !removedMeta?.taskFolderMembers
        return removeRuntimeRegisteredLocalWorktree({
          repo: repo!,
          target: removalTarget,
          registeredWorktree,
          prelistedWorktrees: canReusePrelisted ? registeredWorktrees : undefined,
          removedPushTarget,
          store,
          localOptions: localWorktreeGitOptions,
          hasLocalOptions: Object.keys(localWorktreeGitOptions).length > 0,
          ...removalPolicy,
          runHooks,
          allowFailedArchiveHook,
          deleteBranch,
          ...localRemovalBranchPolicy(options),
          requestedDeleteBranch: options.deleteBranch,
          acquireWatcherRemoval: this.acquireFileWatcherRemoval,
          stopPtys: (accepted) => stopPtys(undefined, undefined, accepted),
          beforeCheckoutDelete: mods.archiveMarkStep(
            options,
            store,
            removalTarget.id,
            cleanupHostId!
          ),
          retirePreservedBranch: cleanup?.retire,
          closeWatchers: (path) => this.closeFileWatchersForRemoval(path),
          preserveBranchHead: (result, fallbackHead) =>
            this.preservedBranchCleanup.preserveHead(result, fallbackHead),
          finishRemoval: async (result, rememberBranch, fallbackHead) => {
            if (rememberBranch) {
              remember(result, fallbackHead)
            } else {
              this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
            }
            await purgeRemovedWorktree()
          },
          onRemoved: emitRemoved,
          publish: () => this.publishWorktreeRemovalChange(repo!.id)
        }).catch(verifyRefusal)
      }))()
    this.removeManagedWorktreeInFlight.track(scopeKey, key, removal)
    try {
      const accepted = await removal.catch(cleanup?.reject)
      // A background removal emits this when Git finishes instead.
      if (!accepted.removing && !accepted.replacementCheckoutAtPath) {
        emitRemoved()
      }
      if (!wait) {
        return accepted
      }
      // oxlint-disable-next-line typescript/return-await -- the in-flight entry covers acceptance only, not the background wait
      return finish(accepted)
    } finally {
      cleanup?.release()
      this.removeManagedWorktreeInFlight.release(scopeKey, removal)
    }
  }
}
