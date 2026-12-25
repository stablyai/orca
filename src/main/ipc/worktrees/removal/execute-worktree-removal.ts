import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  assertLocalWorktreeRemovalServed,
  assertWorktreeRemovalOnline
} from './local-worktree-removal-admission'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { listWorktreesStrict as listGitWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { resolveWorktreeRemovalMetadata } from '../../../workspaces/removal/worktree-removal-repo-owner'
import {
  authorizeUnregisteredWindowsRemoval,
  usesNativeWindowsRemoval
} from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  isMissingPrunableWorktreeRegistration,
  isPrunableGitFileWorktree
} from '../../../workspaces/removal/worktree-prunable-git-file'
import { readCheckoutRootState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../../../workspaces/removal/died-worktree-add-lock'
import { assertNestedWorktreeRemovalApproval } from '../../../workspaces/removal/nested-worktree-removal-plan'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { resolveWorktreeRemovalHomeForHost } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { hasCheckoutOnlyArchiveHook } from '../../../workspace-hooks/checkout-only-archive-hook'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { cleanupUnusedWorktreePushTargetRemote, notifyWorktreesChanged } from '../worktree-remote'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import {
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { removeFolderWorkspace } from './remove-folder-workspace'
import { removeUnregisteredWorktree } from './remove-unregistered-worktree'
import { probeForcedWslCheckout } from './registered-worktree-removal-reads'
import { captureArchiveHookCheckoutGuard } from './archive-hook-checkout-guard'
import {
  assertPreflightUnlocked,
  verifyStaleRemoval,
  runRegisteredArchiveHook
} from './registered-local-worktree-preflight'
import { removeRegisteredLocalWorktree } from './remove-registered-local-worktree'
import { retryFailedLocalWorktreeRemoval } from './retry-failed-local-worktree-removal'
import { retryFailedRemovalUnlessRegistered } from '../../../workspaces/removal/worktree-removal-leftover'

export async function executeWorktreeRemoval(
  context: WorktreeIpcContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  worktreePath: string,
  removalHostId: ExecutionHostId
): Promise<RemoveWorktreeResult> {
  if (isFolderRepo(repo)) {
    // Removing a plain folder workspace touches no files, so it works offline too.
    return removeFolderWorkspace(context, args, repo, repoId, removalHostId)
  }
  assertWorktreeRemovalOnline(repo, worktreePath)
  const { mainWindow, store, runtime } = context
  assertLocalWorktreeRemovalServed(repo, repoId, removalHostId)
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const hasLocalWorktreeGitOptions = Object.keys(localWorktreeGitOptions).length > 0
  // Resolve hooks and shared link paths before listing worktrees so no async I/O runs between listing and preflight.
  const [hooks, archiveOnlyInCheckout, preloadedLinkedPaths] = await Promise.all([
    getEffectiveHooksAsync(repo),
    hasCheckoutOnlyArchiveHook(repo, worktreePath),
    getWorktreeSharedLinkPathsAsync(repo)
  ])
  const registeredWorktrees = await listGitWorktreesStrict(
    repo.path,
    hasLocalWorktreeGitOptions ? localWorktreeGitOptions : undefined
  )
  const removedMeta = resolveWorktreeRemovalMetadata(store, repoId, args.worktreeId, removalHostId)
  const removedPushTarget = removedMeta?.pushTarget
  const registeredWorktree = await findRegisteredWorktreeReleasingDiedAddLock(
    repo.path,
    worktreePath,
    registeredWorktrees,
    resolveWorktreeRemovalHomeForHost(removalHostId),
    localWorktreeGitOptions
  )
  if (args.expectedCheckout) {
    assertNestedWorktreeRemovalApproval(registeredWorktree ? [registeredWorktree] : [], [
      args.expectedCheckout
    ])
  }
  if (
    args.requireMissingCheckout === true &&
    (await readCheckoutRootState(worktreePath, localWorktreeGitOptions)).kind !== 'absent'
  ) {
    return { replacementCheckoutAtPath: true }
  }
  if (
    await retryFailedRemovalUnlessRegistered(
      args.worktreeId,
      worktreePath,
      registeredWorktrees,
      localWorktreeGitOptions,
      () => retryFailedLocalWorktreeRemoval(context, args, removalHostId),
      args.force
    )
  ) {
    return { removing: true }
  }
  await authorizeUnregisteredWindowsRemoval(
    !!registeredWorktree,
    repo.path,
    worktreePath,
    args.force ?? false,
    localWorktreeGitOptions,
    Boolean(removedMeta)
  )
  if (!registeredWorktree) {
    return removeUnregisteredWorktree(
      context,
      args,
      repo,
      repoId,
      worktreePath,
      removalHostId,
      registeredWorktrees,
      removedMeta,
      localWorktreeGitOptions
    )
  }
  const canonicalWorktreePath = registeredWorktree.path

  const deleteBranch = removedMeta?.preserveBranchOnDelete !== true

  assertPreflightUnlocked(registeredWorktree, args.force ?? false)

  const missingPrunableRegistration =
    args.requireMissingCheckout === true &&
    (await isMissingPrunableWorktreeRegistration(registeredWorktree, localWorktreeGitOptions))
  if (args.requireMissingCheckout === true && !missingPrunableRegistration) {
    return { replacementCheckoutAtPath: true }
  }

  // Stale registrations have no checkout to archive; missing cwd must not block metadata cleanup.
  const prunableGitFile =
    !missingPrunableRegistration &&
    !usesNativeWindowsRemoval(canonicalWorktreePath, localWorktreeGitOptions) &&
    (await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions))
  const forcedProbe =
    args.force && removedMeta && !missingPrunableRegistration && !prunableGitFile
      ? await probeForcedWslCheckout(canonicalWorktreePath, localWorktreeGitOptions)
      : undefined
  if (missingPrunableRegistration || prunableGitFile || forcedProbe?.alreadyRemoved) {
    await assertStoredWorktreeCompanionsClean(
      store,
      args.worktreeId,
      canonicalWorktreePath,
      args.force,
      removalHostId,
      args.allowUnverifiedPtyStop
    )
    const removalGate = await runtime.acquireFileWatcherRemoval(canonicalWorktreePath)
    let removalCompleted = false
    let removalResult: RemoveWorktreeResult
    const stopSessions = () =>
      stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
    try {
      if (!args.requireMissingCheckout) {
        await verifyStaleRemoval(repo, canonicalWorktreePath, localWorktreeGitOptions, {
          force: args.force ?? false,
          discardSubmoduleWork: args.allowUnverifiedPtyStop
        })
        await stopSessions()
      }
      removalResult = await removeStaleLocalWorktreeRegistration({
        canonicalWorktreePath,
        repoPath: repo.path,
        localWorktreeGitOptions,
        registeredWorktree,
        deleteBranch,
        force: args.force === true,
        discardSubmoduleWork: args.allowUnverifiedPtyStop === true,
        requireMissingCheckout: args.requireMissingCheckout === true
      })
      if (removalResult.replacementCheckoutAtPath) {
        return removalResult
      }
      removalCompleted = true
    } finally {
      await removalGate.finish(removalCompleted)
    }
    if (args.requireMissingCheckout) {
      await stopSessions()
    }
    await cleanupUnusedWorktreePushTargetRemote(
      repo.path,
      args.worktreeId,
      removedMeta,
      store,
      localWorktreeGitOptions
    )
    rememberPreservedBranchCleanupTarget(
      args.worktreeId,
      removalHostId,
      removalResult,
      registeredWorktree.head,
      removedPushTarget
    )
    runtime.clearOptimisticReconcileToken(args.worktreeId)
    clearFailedWorktreeRemovalRecord(args.worktreeId)
    await cleanupStoredWorktreeCompanions(store, args.worktreeId, canonicalWorktreePath, {
      discardSubmoduleWork: args.allowUnverifiedPtyStop,
      force: args.force,
      deleteBranch,
      hostId: removalHostId
    })
    await removeDeletedCheckoutMetadataAndTransientState(
      { store, runtime },
      args.worktreeId,
      removalHostId,
      args.snapshotPruneBatchId
    )
    const hasArchiveScript = await hasEffectiveArchiveScriptAsync(repo)
    const archiveHookSkipped: ArchiveHookSkipped | undefined = hasArchiveScript
      ? { reason: 'checkout-missing' }
      : undefined
    invalidateAuthorizedRootsCache()
    notifyWorktreesChanged(mainWindow, repoId)
    return {
      ...removalResult,
      ...(archiveHookSkipped ? { archiveHookSkipped } : {})
    }
  }

  const archiveScript = hooks?.scripts.archive
  // Archive failure must refuse before PTY teardown or checkout deletion (#19334).
  const willCheckOrRunArchiveHook = Boolean(archiveScript && !args.skipArchive)
  let archiveHookOverride: ArchiveHookOverride | undefined
  let archiveHookRan = false
  let archiveHookSkipped: ArchiveHookSkipped | undefined
  if (archiveScript) {
    if (args.skipArchive) {
      archiveHookSkipped = { reason: 'skipped' }
    } else {
      const checkoutGuard = await captureArchiveHookCheckoutGuard(
        canonicalWorktreePath,
        localWorktreeGitOptions
      )
      if (!checkoutGuard) {
        archiveHookSkipped = { reason: 'checkout-missing' }
      } else {
        await withWorktreeRemoveStageSpan('archive_hook', 'local', async () => {
          archiveHookOverride = await runRegisteredArchiveHook({
            registeredWorktree,
            repo,
            localOptions: localWorktreeGitOptions,
            worktreeId: args.worktreeId,
            hooks,
            projectStore: store,
            allowFailure: args.allowFailedArchiveHook === true,
            checkoutGuard
          })
          archiveHookRan = !archiveHookOverride
        })
      }
    }
  } else if (archiveOnlyInCheckout) {
    archiveHookSkipped = { reason: 'checkout-only' }
  }

  const archiveHookOutcome = {
    ...(archiveHookOverride ? { archiveHookOverride } : {}),
    ...(archiveHookRan ? { archiveHookRan: true as const } : {}),
    ...(archiveHookSkipped ? { archiveHookSkipped } : {})
  }
  // Reuse the initial listing only when zero async I/O or Git mutations ran since it returned.
  const canReusePrelisted =
    registeredWorktrees.includes(registeredWorktree) &&
    registeredWorktree.prunable !== true &&
    !(args.force === true && process.platform === 'win32') &&
    !willCheckOrRunArchiveHook &&
    !removedMeta?.taskFolderMembers &&
    !args.expectedCheckout
  return removeRegisteredLocalWorktree(
    context,
    args,
    repo,
    repoId,
    registeredWorktree,
    removalHostId,
    removedMeta,
    localWorktreeGitOptions,
    hasLocalWorktreeGitOptions,
    deleteBranch,
    canReusePrelisted ? registeredWorktrees : undefined,
    archiveHookOutcome,
    preloadedLinkedPaths,
    // A hook may rewrite the marker, so only a removal without one keeps the earlier pin.
    willCheckOrRunArchiveHook ? undefined : forcedProbe?.accepted
  )
}
