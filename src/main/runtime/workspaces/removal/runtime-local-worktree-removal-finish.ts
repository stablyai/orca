import {
  CheckoutIdentityRefusal,
  worktreeRemovalOutcome
} from '../../../workspaces/removal/worktree-removal-leftover'
import {
  checkoutRegistrationAfterTrash,
  type CheckoutRegistrationAfterTrash
} from '../../../workspaces/removal/worktree-registration-after-trash'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { SUBMODULE_REMOVAL_REFUSAL } from '#shared/worktree/removal/removal'
import { hasLinkedWorktreeSubmoduleStore } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import { assertWorktreeCleanForRemoval } from '../../../git/worktrees/removal/worktree-removal-preflight'
import type { GitWorktreeExecOptions } from '../../../git/worktrees/worktree-operation-options'
import { captureAcceptedCheckoutGuard } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type { WorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-records'
import { usesNativeWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import {
  removeMissingWorktreeRegistration,
  removeWorktree
} from '../../../git/worktrees/removal/worktree-removal'
import {
  runOrcaWorktreeMutation,
  WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS
} from '../../../workspaces/catalog/orca-worktree-mutation-echo'
import {
  formatWorktreeRemovalError,
  isOrphanedWorktreeError
} from '../../../workspaces/paths/worktree-logic'
import { resolveWorktreeRemovalMetadata } from '../../../workspaces/removal/worktree-removal-repo-owner'
import { leftoverCheckoutRefusal } from '../../../workspaces/removal/leftover-checkout-refusal'
import { cleanupLocalOrphanedWorktreeDirectory } from '../../../workspaces/removal/local-orphaned-worktree-cleanup'
import { recoverPartialLocalWorktreeRemoval } from '../../../workspaces/removal/local-worktree-removal-recovery'
import {
  recordWorktreeDetachedBranch,
  recordWorktreeTrashPath
} from '../../../workspaces/removal/worktree-removal-table'
import type { RuntimeLocalWorktreeRemovalFinishArgs } from './runtime-registered-local-worktree-removal'
import { cleanupRemovedWorktreePushTarget } from './runtime-worktree-push-target-cleanup'
import { CompanionChangesRefusal } from '../task-folder/companion-removal-preflight'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../task-folder/project-worktree-companion-cleanup'

/** A saved force flag cannot authorize discarding submodule work created since acceptance. */
export async function assertResumedSubmodulesSafe(
  args: RuntimeLocalWorktreeRemovalFinishArgs,
  record: WorktreeRemovalRecord,
  options: GitWorktreeExecOptions
): Promise<void> {
  const guard = await captureAcceptedCheckoutGuard(record.worktreePath, options, {
    gitdir: record.gitdir
  })
  if (record.force && args.allowUnverifiedPtyStop) {
    return
  }
  if (guard.markerOptions.forbidAnyMarker) {
    // Git can drop a missing checkout's submodule repositories even without --force.
    if (await hasLinkedWorktreeSubmoduleStore(args.repo.path, record.worktreePath, options)) {
      throw new Error(SUBMODULE_REMOVAL_REFUSAL)
    }
  } else if (record.force) {
    await assertWorktreeCleanForRemoval(record.worktreePath, true, options)
  }
}

/** Git's delete and everything after it; the refusals and teardown before it already ran. */
export function finishRuntimeLocalWorktreeRemoval(
  args: RuntimeLocalWorktreeRemovalFinishArgs,
  refreshed: GitWorktreeInfo,
  gate: { finish: (removed: boolean) => Promise<void> },
  checkoutDeleteSignal?: AbortSignal,
  beforeCheckoutDelete?: () => Promise<void>,
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {}
): Promise<{ result: RemoveWorktreeResult; notifyRemoved: boolean }> {
  // Hold structural watcher echoes through Git removal, branch delete, and host-state purge.
  return runOrcaWorktreeMutation(
    args.repo.id,
    () =>
      runFinishRuntimeLocalWorktreeRemoval(
        args,
        refreshed,
        gate,
        checkoutDeleteSignal,
        async () => {
          await assertStoredWorktreeCompanionsClean(
            args.store,
            args.target.id,
            refreshed.path,
            args.force,
            getRepoExecutionHostId(args.repo),
            args.allowUnverifiedPtyStop,
            { checkForcedChanges: args.keepCompanionChanges }
          )
          await beforeCheckoutDelete?.()
        },
        markerOptions
      ),
    { maxHoldMs: WORKTREE_REMOVE_MUTATION_MAX_HOLD_MS }
  )
}

async function runFinishRuntimeLocalWorktreeRemoval(
  args: RuntimeLocalWorktreeRemovalFinishArgs,
  refreshed: GitWorktreeInfo,
  gate: { finish: (removed: boolean) => Promise<void> },
  checkoutDeleteSignal?: AbortSignal,
  beforeCheckoutDelete?: () => Promise<void>,
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {}
): Promise<{ result: RemoveWorktreeResult; notifyRemoved: boolean }> {
  const { repo } = args
  const localOptions = args.backgroundBranchProof
    ? { ...args.localOptions, backgroundBranchProof: true }
    : args.localOptions
  const canonicalPath = refreshed.path
  const native = usesNativeWindowsRemoval(canonicalPath, localOptions)
  const hasInlineGuard =
    markerOptions.expectedMarker !== undefined || markerOptions.forbidAnyMarker === true
  let removalResult: RemoveWorktreeResult | undefined
  let completed = false
  let registration: CheckoutRegistrationAfterTrash = 'absent'
  try {
    try {
      removalResult = args.preserveBranchHead(
        await removeWorktree(repo.path, canonicalPath, args.force, {
          ...(!args.deleteBranch ? { deleteBranch: args.deleteBranch } : {}),
          ...(args.verifiedMergedBranch ? { verifiedMergedBranch: args.verifiedMergedBranch } : {}),
          knownRemovedWorktree: refreshed,
          onDetachedCleanupError: async (result) => {
            removalResult = result
            await recordWorktreeDetachedBranch(args.target.id, result.preservedBranch)
          },
          ...localOptions,
          ...markerOptions,
          ...(checkoutDeleteSignal ? { checkoutDeleteSignal } : {}),
          ...(beforeCheckoutDelete ? { beforeCheckoutDelete } : {})
        }),
        refreshed.head
      )
    } catch (error) {
      // A refused check deleted nothing; recovery must not delete the folder anyway.
      if (
        error instanceof CheckoutIdentityRefusal ||
        (args.keepCompanionChanges && error instanceof CompanionChangesRefusal) ||
        native
      ) {
        throw error
      }
      const leftoverRefusal = args.force
        ? null
        : leftoverCheckoutRefusal(
            canonicalPath,
            localOptions,
            resolveWorktreeRemovalMetadata(
              args.store,
              repo.id,
              args.target.id,
              getRepoExecutionHostId(repo)
            )
          )
      let trashed = false
      const onTrashed = (trashPath: string) => {
        trashed = true
        return recordWorktreeTrashPath(args.target.id, trashPath)
      }
      const checkReplacedAfterTrash = () =>
        trashed
          ? checkoutRegistrationAfterTrash(
              { repoPath: repo.path, worktreePath: canonicalPath },
              { ...localOptions, signal: checkoutDeleteSignal }
            )
          : Promise.resolve<CheckoutRegistrationAfterTrash>('absent')
      const recovered = await recoverPartialLocalWorktreeRemoval({
        error,
        force: args.force,
        leftoverRefusal,
        canonicalWorktreePath: canonicalPath,
        repoPath: repo.path,
        localWorktreeGitOptions: localOptions,
        registeredWorktree: refreshed,
        deleteBranch: args.deleteBranch,
        verifiedMergedBranch: args.verifiedMergedBranch,
        closeWatcher: args.closeWatchers,
        signal: checkoutDeleteSignal,
        onTrashed,
        ...markerOptions,
        ...(!hasInlineGuard && beforeCheckoutDelete
          ? { beforeLeftoverDelete: beforeCheckoutDelete }
          : {})
      })
      if (recovered) {
        removalResult ??= recovered
        registration = await checkReplacedAfterTrash()
        completed = true
      } else if (isOrphanedWorktreeError(error)) {
        await beforeCheckoutDelete?.()
        await cleanupLocalOrphanedWorktreeDirectory(
          repo.path,
          canonicalPath,
          localOptions,
          leftoverRefusal,
          args.closeWatchers,
          checkoutDeleteSignal,
          markerOptions,
          onTrashed
        )
        await removeMissingWorktreeRegistration(repo.path, canonicalPath, localOptions).catch(
          () => {}
        )
        registration = await checkReplacedAfterTrash()
        if (registration === 'absent' && !removalResult) {
          await cleanupStoredWorktreeCompanions(args.store, args.target.id, canonicalPath, {
            discardSubmoduleWork: args.allowUnverifiedPtyStop,
            keepCompanionChanges: args.keepCompanionChanges,
            beforeCompanionDelete: args.beforeCompanionDelete,
            force: args.force,
            deleteBranch: args.deleteBranch,
            hostId: getRepoExecutionHostId(repo)
          })
          await cleanupRemovedWorktreePushTarget(args)
          await args.finishRemoval(undefined, false, refreshed.head)
          completed = true
          return worktreeRemovalOutcome(undefined, registration)
        }
      } else {
        throw new Error(formatWorktreeRemovalError(error, canonicalPath, args.force))
      }
    }
    completed = true
    if (registration === 'absent') {
      await cleanupStoredWorktreeCompanions(args.store, args.target.id, canonicalPath, {
        discardSubmoduleWork: args.allowUnverifiedPtyStop,
        keepCompanionChanges: args.keepCompanionChanges,
        beforeCompanionDelete: args.beforeCompanionDelete,
        force: args.force,
        deleteBranch: args.deleteBranch,
        hostId: getRepoExecutionHostId(repo)
      })
      try {
        await cleanupRemovedWorktreePushTarget(args)
      } finally {
        // Awaited so the removal result lands only after the host-state purge (and
        // the Codex pretrust deletion inside it) has finished.
        await args.finishRemoval(removalResult, true, refreshed.head)
        const { pushTarget, formerPushTargets } = args.savedPushTargets
        if (removalResult?.preservedBranch && !pushTarget && !formerPushTargets) {
          removalResult = { ...removalResult, preservedBranchRefOnly: true }
        }
      }
    }
    // Omit preservedBranch when a kept path skipped saving its cleanup target so force-delete is not offered.
    return worktreeRemovalOutcome(removalResult, registration)
  } finally {
    await gate.finish(completed && registration === 'absent')
  }
}
