import { worktreeRemovalLifetime } from '../../../workspaces/removal/worktree-removal-lifetime'
import {
  CheckoutIdentityRefusal,
  worktreeRemovalOutcome
} from '../../../workspaces/removal/worktree-removal-leftover'
import {
  checkoutRegistrationAfterTrash,
  type CheckoutRegistrationAfterTrash
} from '../../../workspaces/removal/worktree-registration-after-trash'
import { prepareRegisteredLocalWorktreeRemoval } from './registered-local-worktree-preflight'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import type { Repo } from '../../../../shared/repository/repo-types'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  removeMissingWorktreeRegistration,
  removeWorktree
} from '../../../git/worktrees/removal/worktree-removal'
import { cleanupLocalOrphanedWorktreeDirectory } from '../../../workspaces/removal/local-orphaned-worktree-cleanup'
import { recoverPartialLocalWorktreeRemoval } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { assertNestedWorktreeRemovalApproval } from '../../../workspaces/removal/nested-worktree-removal-plan'
import { cleanupUnusedWorktreePushTargetRemote } from '../worktree-remote'
import {
  runOrcaWorktreeMutation,
  WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
} from '../listing/orca-worktree-mutation-echo'
import { formatWorktreeRemovalError, isOrphanedWorktreeError } from '../paths/worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import {
  preserveBranchHeadFallback,
  rememberPreservedBranchCleanupTarget
} from './preserved-branch-cleanup'
import { stopPtysForDestructiveWorktreeRemoval } from './worktree-removal-ownership'
import * as backgroundRemoval from '../../../workspaces/removal/worktree-background-removal'
import {
  clearFailedWorktreeRemovalRecord,
  recordWorktreeTrashPath
} from '../../../workspaces/removal/worktree-removal-table'
import { finishAlreadyRemovedLocalWorktree } from '../../../workspaces/removal/already-removed-local-worktree'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
import { assertStoredWorktreeCompanionsClean } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { purgeRemovedLocalWorktree } from './registered-local-worktree-purge'

export async function removeRegisteredLocalWorktree(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  registeredWorktree: GitWorktreeInfo,
  removalHostId: ExecutionHostId,
  removedMeta: WorktreeMeta | undefined,
  localWorktreeGitOptions: LocalProjectWorktreeGitOptions,
  hasLocalWorktreeGitOptions: boolean,
  deleteBranch: boolean,
  prelistedWorktrees?: readonly GitWorktreeInfo[],
  archiveHookOutcome?: Pick<
    RemoveWorktreeResult,
    'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped'
  >,
  preloadedLinkedPaths?: string[],
  checkoutGuard?: { gitdir: string | undefined }
): Promise<RemoveWorktreeResult> {
  const canonicalWorktreePath = registeredWorktree.path
  const { expectedCheckout, force = false } = args
  await assertStoredWorktreeCompanionsClean(
    context.store,
    args.worktreeId,
    canonicalWorktreePath,
    args.force,
    removalHostId
  )
  // Always refresh the graph when expectedCheckout approval is enforced so branch/HEAD advances cannot slip through.
  const prepared = await prepareRegisteredLocalWorktreeRemoval({
    repo,
    registeredWorktree,
    force,
    discardSubmoduleWork: args.allowUnverifiedPtyStop === true,
    localOptions: localWorktreeGitOptions,
    hasLocalOptions: hasLocalWorktreeGitOptions,
    checkoutGuard,
    linkedPaths: preloadedLinkedPaths ?? (await getWorktreeSharedLinkPathsAsync(repo)),
    prelistedWorktrees: !expectedCheckout && preloadedLinkedPaths ? prelistedWorktrees : undefined,
    beforeUnlockCheck: expectedCheckout
      ? (refreshed) => assertNestedWorktreeRemovalApproval([refreshed], [expectedCheckout])
      : undefined
  })
  const cleanupPushTarget = () =>
    cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedMeta,
      context.store,
      localWorktreeGitOptions
    )
  const purgeRemoved = (withStageSpans: boolean): Promise<void> => {
    clearFailedWorktreeRemovalRecord(args.worktreeId)
    return purgeRemovedLocalWorktree({
      context,
      args,
      repoId,
      canonicalWorktreePath,
      removalHostId,
      deleteBranch,
      cleanupPushTarget,
      withStageSpans
    })
  }
  if (!prepared) {
    const result = await finishAlreadyRemovedLocalWorktree({
      repoId,
      repoPath: repo.path,
      worktree: registeredWorktree,
      deleteBranch,
      localOptions: localWorktreeGitOptions,
      acquireWatcherRemoval: (path) => context.runtime.acquireFileWatcherRemoval(path),
      teardown: () =>
        stopPtysForDestructiveWorktreeRemoval(context.runtime, args.worktreeId, {
          allowUnverifiedStop: args.allowUnverifiedPtyStop
        })
    })
    rememberPreservedBranchCleanupTarget(
      args.worktreeId,
      removalHostId,
      result,
      registeredWorktree.head,
      removedMeta?.pushTarget
    )
    await purgeRemoved(true)
    context.runtime.publishWorktreeRemovalChange(repoId)
    return { ...result, ...archiveHookOutcome }
  }
  const { refreshed: refreshedRegisteredWorktree, guard, removeLinkedPaths } = prepared

  const background = backgroundRemoval.removesInBackground(
    canonicalWorktreePath,
    localWorktreeGitOptions
  )
  const prepare = async (): Promise<RemoveWorktreeResult> => {
    const removalGate = await withWorktreeRemoveStageSpan('watcher_gate', 'local', async () =>
      context.runtime.acquireFileWatcherRemoval(canonicalWorktreePath)
    )
    let accepted = false
    try {
      await prepared.verifyUnlocked()
      // Fence watcher/spawn installs through linked-path cleanup, Git removal and recursive fallback; PTYs must release handles first.
      await withWorktreeRemoveStageSpan('pty_sweep', 'local', async () => {
        await stopPtysForDestructiveWorktreeRemoval(context.runtime, args.worktreeId, {
          allowUnverifiedStop: args.allowUnverifiedPtyStop
        })
      })

      await removeLinkedPaths()
      accepted = true
    } finally {
      if (!accepted) {
        await removalGate.finish(false)
      }
    }

    // Read before the purge drops the row; listeners hear `removed` after it.
    const removedIdentity = worktreeHostIdentity(context.store, args.worktreeId, removalHostId)
    const finishBody = async (checkoutDeleteSignal?: AbortSignal) => {
      let removalResult: RemoveWorktreeResult | undefined
      let removalCompleted = false
      let registration: CheckoutRegistrationAfterTrash = 'absent'
      try {
        try {
          const removeOptions = {
            ...(!deleteBranch ? { deleteBranch } : {}),
            // Reuse the authoritative listing instead of rescanning siblings during deletion.
            knownRemovedWorktree: refreshedRegisteredWorktree,
            ...localWorktreeGitOptions,
            ...guard.markerOptions,
            checkoutDeleteSignal,
            beforeCheckoutDelete: guard.verify
          }
          removalResult = preserveBranchHeadFallback(
            await withWorktreeRemoveStageSpan('git_remove', 'local', async () =>
              removeWorktree(repo.path, canonicalWorktreePath, force, removeOptions)
            ),
            refreshedRegisteredWorktree.head
          )
        } catch (error) {
          if (
            error instanceof CheckoutIdentityRefusal ||
            usesNativeWindowsRemoval(canonicalWorktreePath, localWorktreeGitOptions)
          ) {
            throw error
          }
          let trashed = false
          const onTrashed = (trashPath: string) => {
            trashed = true
            return recordWorktreeTrashPath(args.worktreeId, trashPath)
          }
          const checkReplacedAfterTrash = () =>
            trashed
              ? checkoutRegistrationAfterTrash(
                  { repoPath: repo.path, worktreePath: canonicalWorktreePath },
                  { ...localWorktreeGitOptions, signal: checkoutDeleteSignal }
                )
              : Promise.resolve<CheckoutRegistrationAfterTrash>('absent')
          // Git deregisters even when its recursive filesystem deletion fails partway.
          const recoveredRemovalResult = await recoverPartialLocalWorktreeRemoval({
            error,
            force,
            canonicalWorktreePath,
            repoPath: repo.path,
            localWorktreeGitOptions,
            registeredWorktree: refreshedRegisteredWorktree,
            deleteBranch,
            closeWatcher: (worktreePath) =>
              context.runtime.closeFileWatchersForRemoval(worktreePath),
            signal: checkoutDeleteSignal,
            onTrashed,
            ...guard.markerOptions
          })
          if (recoveredRemovalResult) {
            removalResult = recoveredRemovalResult
            registration = await checkReplacedAfterTrash()
          } else if (isOrphanedWorktreeError(error)) {
            await guard.verify()
            console.warn(
              `[worktrees] Orphaned worktree detected at ${canonicalWorktreePath}, cleaning up`
            )
            await cleanupLocalOrphanedWorktreeDirectory(
              repo.path,
              canonicalWorktreePath,
              localWorktreeGitOptions,
              (path) => context.runtime.closeFileWatchersForRemoval(path),
              checkoutDeleteSignal,
              guard.markerOptions,
              onTrashed
            )
            await removeMissingWorktreeRegistration(
              repo.path,
              canonicalWorktreePath,
              localWorktreeGitOptions
            ).catch(() => {})
            registration = await checkReplacedAfterTrash()
            if (registration === 'absent') {
              await purgeRemoved(false)
            }
            removalCompleted = true
            return worktreeRemovalOutcome(undefined, registration)
          } else {
            throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, force))
          }
        }
        removalCompleted = true
      } finally {
        await removalGate.finish(removalCompleted && registration === 'absent')
      }
      if (registration === 'absent') {
        rememberPreservedBranchCleanupTarget(
          args.worktreeId,
          removalHostId,
          removalResult,
          refreshedRegisteredWorktree.head,
          removedMeta?.pushTarget
        )
        await purgeRemoved(true)
      }
      // Omit preservedBranch when a kept path skipped saving its cleanup target so force-delete is not offered.
      return worktreeRemovalOutcome(removalResult, registration)
    }
    const finish = (checkoutDeleteSignal?: AbortSignal) =>
      // Hold structural watcher echoes through Git removal, branch delete, and metadata purge.
      runOrcaWorktreeMutation(repoId, () => finishBody(checkoutDeleteSignal), {
        maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
      })
    if (!background) {
      const { result } = await finish()
      context.runtime.publishWorktreeRemovalChange(repoId)
      return { ...result, ...archiveHookOutcome }
    }
    // After acceptance, deletion must survive request cancellation; other views observe the host's removing marker.
    void backgroundRemoval.startBackgroundWorktreeRemoval({
      removal: {
        worktreeId: args.worktreeId,
        repoId,
        repoPath: repo.path,
        worktree: refreshedRegisteredWorktree,
        gitdir: guard.gitdir,
        deleteBranch,
        force
      },
      run: async (stopSignal) => {
        const { result, notifyRemoved } = await finish(stopSignal)
        if (notifyRemoved) {
          context.options?.onWorktreeLifecycle?.({
            kind: 'removed',
            worktreeId: args.worktreeId,
            path: canonicalWorktreePath,
            ...removedIdentity
          })
        }
        return { ...result, ...archiveHookOutcome }
      },
      publish: () => context.runtime.publishWorktreeRemovalChange(repoId),
      admissionFailed: () => removalGate.finish(false)
    })
    await backgroundRemoval.waitForWorktreeRemovalAcceptance(args.worktreeId)
    return { removing: true, ...archiveHookOutcome }
  }
  return background ? worktreeRemovalLifetime.withPreparation(prepare) : prepare()
}
