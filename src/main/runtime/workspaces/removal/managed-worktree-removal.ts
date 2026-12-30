import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import { findRegisteredDeletableWorktree } from '../../../workspaces/removal/worktree-removal-safety'
import { cleanupGate, cleanupTarget } from '../../../workspaces/removal/cleanup-gate'
import type { ManagedWorktreeRemovalHost } from './managed-worktree-removal-host'
import type { InterruptedWorktreeRemovals } from './interrupted-worktree-removals'
import { RuntimeWorktreeRemovalInFlight } from './runtime-worktree-removal-in-flight'
import {
  backgroundRemovalSettlement,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  rejectRetiredBranchCleanup,
  type RuntimePreservedBranchCleanup
} from '../../repositories/runtime-preserved-branch-cleanup'
import { preservedBranchCleanupScopeKey } from '../../../../shared/git/branches/preserved-branch-cleanup'
import {
  getRuntimeWorktreeRemovalOptionsKey,
  localRemovalBranchPolicy,
  worktreeRemovalTargetHost,
  type RemoveManagedWorktreeOptions
} from '../catalog/runtime-worktree-selection'
import { withWorktreeSpan } from '../../../observability/instrumentation'
import {
  assertWslMoveWorkspaceWritable,
  isWslMoveSourceHost
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'

/** Removes a worktree on its own host: stops what runs there, then its checkout, branch and saved state. */
export class ManagedWorktreeRemoval {
  private readonly inFlight = new RuntimeWorktreeRemovalInFlight()

  constructor(
    private readonly host: ManagedWorktreeRemovalHost,
    private readonly preservedBranchCleanup: RuntimePreservedBranchCleanup,
    private readonly interruptedRemovals: InterruptedWorktreeRemovals
  ) {}

  async remove(
    worktreeSelector: string,
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const requestedHostId = parseExecutionHostId(options.hostId)?.id
    const removalTarget =
      options.resolvedTarget ?? (await this.host.resolveTarget(worktreeSelector, requestedHostId))
    const targetHostId = worktreeRemovalTargetHost(removalTarget, requestedHostId)
    const guardedTarget = cleanupTarget(
      removalTarget.id,
      targetHostId,
      removalTarget.instanceId ?? removalTarget.registered?.instanceId,
      removalTarget.path
    )
    const guarded = cleanupGate.owns(guardedTarget, options.beforePtyStop)
    const leave = guarded ? undefined : cleanupGate.admit(guardedTarget)
    try {
      return await this.removeResolved(options, removalTarget, guarded)
    } finally {
      if (leave) {
        const settling = backgroundRemovalSettlement(removalTarget.id)
        if (settling) {
          void settling.then(leave, leave)
        } else {
          leave()
        }
      }
    }
  }

  private async removeResolved(
    options: RemoveManagedWorktreeOptions,
    removalTarget: RuntimeWorktreeRemovalTarget,
    guarded: boolean
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const context = await this.removalContext(options, removalTarget)
    const { store, requestedHostId, mods, fenceHostId, cleanupHostId } = context
    // Why: a retry or a second client asking while Git still deletes joins that removal.
    const wait = options.waitForBackgroundRemoval
    const pending = waitForPendingWorktreeRemoval(
      removalTarget.id,
      requestedHostId,
      options.deleteBranch
    )
    if (pending) {
      if (guarded) {
        throw new Error('removal_in_progress')
      }
      await mods.waitForWorktreeRemovalAcceptance(removalTarget.id, cleanupHostId)
      return wait ? pending.catch(rejectRetiredBranchCleanup) : { removing: true }
    }
    // Identity read now: the purge drops the row before listeners hear `removed`.
    const removed = {
      kind: 'removed' as const,
      worktreeId: removalTarget.id,
      path: removalTarget.path,
      ...worktreeHostIdentity(store, removalTarget.id, fenceHostId)
    }
    const emitRemoved = (): void => this.host.changes.emitLifecycle(removed)
    const scope = { worktreeId: removed.worktreeId, hostId: removed.hostId ?? 'local' } as const
    const scopeKey = preservedBranchCleanupScopeKey(scope)
    const key =
      guarded || options.beforeCallerStop ? null : getRuntimeWorktreeRemovalOptionsKey(options)
    const finish = (accepted: RemoveWorktreeResult) =>
      mods
        .finishAcceptedWorktreeRemoval(accepted, removalTarget.id, cleanupHostId)
        .catch(rejectRetiredBranchCleanup)
    const inFlightRemoval = this.inFlight.get(scopeKey, removalTarget.id, key)
    if (inFlightRemoval) {
      return wait ? finish(await inFlightRemoval) : inFlightRemoval
    }
    const branches = this.preservedBranchCleanup
    const cleanup = branches.suspend(scope.worktreeId, scope.hostId)
    const removal = (async (): Promise<RemoveWorktreeResult & { warning?: string }> =>
      withWorktreeSpan({ stage: 'remove', path: removalTarget.path }, async () => {
        return this.executeRemoval(context, options, removalTarget, guarded, cleanup, emitRemoved)
      }))()
    this.inFlight.track(scopeKey, key, removal)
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
      this.inFlight.release(scopeKey, removal)
    }
  }

  private async removalContext(
    options: RemoveManagedWorktreeOptions,
    removalTarget: RuntimeWorktreeRemovalTarget
  ) {
    const { force = false, runHooks = false, allowUnverifiedPtyStop = false } = options
    const { keepCompanionChanges } = options
    const removalPolicy = { force, allowUnverifiedPtyStop, keepCompanionChanges }
    const allowFailedArchiveHook = options.allowFailedArchiveHook ?? false
    const store = this.host.requireStore()
    const requestedHostId = parseExecutionHostId(options.hostId)?.id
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
    return {
      force,
      runHooks,
      removalPolicy,
      allowFailedArchiveHook,
      store,
      requestedHostId,
      mods,
      removeOrphanOrFolderWorktree,
      removeRuntimeRegisteredLocalWorktree,
      repoOwner,
      repo,
      fenceHostId,
      cleanupHostId
    }
  }

  private async executeRemoval(
    context: Awaited<ReturnType<ManagedWorktreeRemoval['removalContext']>>,
    options: RemoveManagedWorktreeOptions,
    removalTarget: RuntimeWorktreeRemovalTarget,
    guarded: boolean,
    cleanup: ReturnType<RuntimePreservedBranchCleanup['suspend']>,
    emitRemoved: () => void
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const {
      force,
      runHooks,
      removalPolicy,
      allowFailedArchiveHook,
      store,
      mods,
      removeOrphanOrFolderWorktree,
      removeRuntimeRegisteredLocalWorktree,
      repoOwner,
      repo,
      cleanupHostId
    } = context
    if (repoOwner.kind === 'ambiguous') {
      throw new Error(
        `Workspace identity is ambiguous across hosts: ${removalTarget.id}. Retry with an explicit host.`
      )
    }
    await cleanup?.drained
    mods.assertRuntimeWorktreeRemovalRepoUnchanged(store, removalTarget)
    this.host.assertNoLiveChildWorker(removalTarget.id, cleanupHostId)
    const purgeRemovedWorktree = (): Promise<void> =>
      this.host.purge(store, removalTarget.id, removalTarget.repoId, cleanupHostId)
    const stopPtys = this.host.ptyStopFor(removalTarget.id, options)
    const orphanOrFolderResult = await removeOrphanOrFolderWorktree({
      runtime: this.host.registrations,
      removal: this.host.records,
      store,
      removalTarget,
      cleanupHostId,
      removalHostId: cleanupHostId,
      repo,
      ...removalPolicy,
      archive: { runHooks, allowFailedArchiveHook },
      recheckCleanup: guarded ? options.beforePtyStop : undefined,
      beforeCallerStop: options.beforeCallerStop
    })
    if (orphanOrFolderResult) {
      return orphanOrFolderResult
    }
    // Use one host for list/prune/delete; executionHostId-only SSH rows must never fall back to this client. Missing/folder repos returned earlier.
    const route = mods.resolveWorktreeRemovalRoute(cleanupHostId!)
    const { localWorktreeGitOptions, registeredWorktrees } = await mods.listWorktreesOnRemovalRoute(
      route,
      repo!,
      this.host.requireStore(),
      removalTarget.path
    )
    const removedMeta = mods.resolveWorktreeRemovalMetadata(
      store,
      removalTarget.repoId,
      removalTarget.id,
      cleanupHostId!,
      repoOwner.kind === 'resolved' ? repoOwner.ownerCount : undefined
    )
    const removedPushTarget = removedMeta?.pushTarget ?? removalTarget.pushTarget
    const registeredWorktree = guarded
      ? findRegisteredDeletableWorktree(
          repo!.path,
          removalTarget.path,
          registeredWorktrees,
          mods.resolveWorktreeRemovalHome(route)
        )
      : await mods.findRegisteredWorktreeReleasingDiedAddLock(
          repo!.path,
          removalTarget.path,
          registeredWorktrees,
          mods.resolveWorktreeRemovalHome(route),
          localWorktreeGitOptions
        )
    if (
      guarded &&
      ((!registeredWorktree && !options.requireMissingCheckout) ||
        registeredWorktree?.locked ||
        mods.failedWorktreeRemovals.has(removalTarget.id))
    ) {
      throw new Error('Checkout changed or has an unresolved removal.')
    }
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
      !guarded &&
      (await this.interruptedRemovals.retry(
        route,
        removalTarget,
        registeredWorktrees,
        options,
        localWorktreeGitOptions
      ))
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
        acquireWatcherRemoval: this.host.fileWatchers.acquireRemoval,
        retirePreservedBranch: cleanup?.retire,
        stopPtys,
        finishRemoval: async () => {
          this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
          await purgeRemovedWorktree()
          this.host.changes.notifyWorktrees(repo!.id)
        }
      })
    }
    const remember = (result: RemoveWorktreeResult | undefined, head?: string) =>
      this.preservedBranchCleanup.remember(
        removalTarget.id,
        cleanupHostId,
        result,
        head,
        removedPushTarget
      )
    const deleteBranch = options.deleteBranch ?? removedMeta?.preserveBranchOnDelete !== true
    const verifyRefusal = cleanup?.onRefusal(registeredWorktree, async () => {
      const { registeredWorktrees: rows, localWorktreeGitOptions: git } =
        await mods.listWorktreesOnRemovalRoute(route, repo!, store, removalTarget.path)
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
      acquireWatcherRemoval: this.host.fileWatchers.acquireRemoval,
      beforePrune: options.beforePtyStop,
      // Git prunes a missing checkout's registration before this teardown; a veto there would strand it.
      stopPtys: options.requireMissingCheckout
        ? this.host.ptyStopFor(removalTarget.id, { ...options, beforePtyStop: undefined })
        : stopPtys,
      retirePreservedBranch: cleanup?.retire,
      rememberPreservedBranch: (result) => remember(result, registeredWorktree.head),
      purgeRemovedWorktree,
      notifyWorktreesChanged: () => this.host.changes.notifyWorktrees(repo!.id)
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
      acquireWatcherRemoval: this.host.fileWatchers.acquireRemoval,
      stopPtys: (accepted) => stopPtys(undefined, undefined, accepted),
      beforeCheckoutDelete: mods.archiveMarkStep(options, store, removalTarget.id, cleanupHostId!),
      retirePreservedBranch: cleanup?.retire,
      closeWatchers: (path) => this.host.fileWatchers.closeForRemoval(path),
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
      publish: () => this.host.changes.publishRemoval(repo!.id)
    }).catch(verifyRefusal)
  }
}
