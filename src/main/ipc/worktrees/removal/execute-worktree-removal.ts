import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { assertRemovalHostMatchesRepoRow } from '../repo-host-ownership'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { assertWorktreeUnlockedForRemoval } from '../../../../shared/worktree/removal/removal'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { listWorktreesStrict as listGitWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import {
  SshHostNotServedError,
  SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE
} from '../../../providers/ssh-host-not-served-error'
import { resolveWorktreeRemovalMetadata } from '../../../workspaces/removal/worktree-removal-repo-owner'
import {
  authorizeUnregisteredWindowsRemoval,
  nativeWindowsMarkerMissing,
  usesNativeWindowsRemoval
} from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  isMissingPrunableWorktreeRegistration,
  isPrunableGitFileWorktree
} from '../../../workspaces/removal/worktree-prunable-git-file'
import {
  isCheckoutMarkerAbsentForArchiveHook,
  readCheckoutRootState
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../../../workspaces/removal/died-worktree-add-lock'
import { assertNestedWorktreeRemovalApproval } from '../../../workspaces/removal/nested-worktree-removal-plan'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { cleanupStoredWorktreeCompanions } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { resolveWorktreeRemovalHomeForHost } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { getEffectiveHooksAsync, runHook } from '../../../workspace-hooks/hooks'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { cleanupUnusedWorktreePushTargetRemote, notifyWorktreesChanged } from '../worktree-remote'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'
import { formatWorktreeRemovalError } from '../paths/worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import {
  assertLocalCheckoutsRemovable,
  assertNoProcessesInRemovedCheckouts,
  removeDeletedCheckoutMetadataAndTransientState,
  stopPtysForDestructiveWorktreeRemoval
} from './worktree-removal-ownership'
import { removeFolderWorkspace } from './remove-folder-workspace'
import { removeUnregisteredWorktree } from './remove-unregistered-worktree'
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
  const { mainWindow, store, runtime } = context
  if (isFolderRepo(repo)) {
    return removeFolderWorkspace(context, args, repo, repoId, removalHostId)
  }
  assertRemovalHostMatchesRepoRow(repo, repoId, removalHostId)
  if (repo.connectionId) {
    throw new SshHostNotServedError(repo.connectionId, SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE)
  }
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const hasLocalWorktreeGitOptions = Object.keys(localWorktreeGitOptions).length > 0
  // Resolve hooks and shared link paths before listing worktrees so no async I/O runs between listing and preflight.
  const [hooks, preloadedLinkedPaths] = await Promise.all([
    getEffectiveHooksAsync(repo),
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
      removedPushTarget,
      localWorktreeGitOptions
    )
  }
  const canonicalWorktreePath = registeredWorktree.path

  const deleteBranch = removedMeta?.preserveBranchOnDelete !== true

  try {
    assertWorktreeUnlockedForRemoval(registeredWorktree)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, args.force ?? false))
  }

  const missingPrunableRegistration =
    args.requireMissingCheckout === true &&
    (await isMissingPrunableWorktreeRegistration(registeredWorktree, localWorktreeGitOptions))
  if (args.requireMissingCheckout === true && !missingPrunableRegistration) {
    return { replacementCheckoutAtPath: true }
  }

  // Stale registrations have no checkout to archive; missing cwd must not block metadata cleanup.
  if (
    missingPrunableRegistration ||
    (!usesNativeWindowsRemoval(canonicalWorktreePath, localWorktreeGitOptions) &&
      ((await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions)) ||
        (args.force === true &&
          process.platform === 'win32' &&
          (isWindowsAbsolutePathLike(canonicalWorktreePath) ||
            !!localWorktreeGitOptions.wslDistro) &&
          removedMeta &&
          (await isAlreadyRemovedWorktreePath(canonicalWorktreePath, localWorktreeGitOptions)))))
  ) {
    await assertLocalCheckoutsRemovable(store, args, canonicalWorktreePath, removalHostId)
    const removalGate = await runtime.acquireFileWatcherRemoval(canonicalWorktreePath)
    let removalCompleted = false
    let removalResult: RemoveWorktreeResult
    const stopSessions = () =>
      stopPtysForDestructiveWorktreeRemoval(runtime, args.worktreeId, {
        allowUnverifiedStop: args.allowUnverifiedPtyStop
      })
    try {
      if (!args.requireMissingCheckout) {
        await stopSessions()
      }
      removalResult = await removeStaleLocalWorktreeRegistration({
        canonicalWorktreePath,
        repoPath: repo.path,
        localWorktreeGitOptions,
        registeredWorktree,
        deleteBranch,
        force: args.force === true,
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
      removedPushTarget,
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
    } else if (
      (await nativeWindowsMarkerMissing(canonicalWorktreePath, localWorktreeGitOptions)) ||
      (await isCheckoutMarkerAbsentForArchiveHook(canonicalWorktreePath, localWorktreeGitOptions))
    ) {
      archiveHookSkipped = { reason: 'checkout-missing' }
    } else {
      // The hook can change the checkout, and a refused delete must leave it as it was.
      await assertNoProcessesInRemovedCheckouts(store, args, canonicalWorktreePath, removalHostId)
      await withWorktreeRemoveStageSpan('archive_hook', 'local', async () => {
        const result = await runHook(
          'archive',
          canonicalWorktreePath,
          repo,
          undefined,
          localWorktreeGitOptions,
          { identity: { worktreeId: args.worktreeId }, hooks, projectStore: store }
        )
        archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
          worktreePath: canonicalWorktreePath,
          result,
          allowFailure: args.allowFailedArchiveHook === true
        })
        archiveHookRan = !archiveHookOverride
      })
    }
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
    !(!args.force && Boolean(removedMeta?.taskFolderMembers)) &&
    !args.expectedCheckout
  return removeRegisteredLocalWorktree(
    context,
    args,
    repo,
    repoId,
    registeredWorktree,
    removalHostId,
    removedPushTarget,
    localWorktreeGitOptions,
    hasLocalWorktreeGitOptions,
    deleteBranch,
    canReusePrelisted ? registeredWorktrees : undefined,
    archiveHookOutcome,
    preloadedLinkedPaths
  )
}
