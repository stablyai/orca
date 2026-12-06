import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { assertRemovalHostMatchesRepoRow } from '../repo-host-ownership'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { assertWorktreeUnlockedForRemoval } from '../../../../shared/worktree/removal/removal'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { listVisibleWorktreeGraphStrict } from '../../../git/worktrees/catalog/worktree-listing'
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
import { isPrunableGitFileWorktree } from '../../../workspaces/removal/worktree-prunable-git-file'
import { isCheckoutMarkerAbsentForArchiveHook } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { clearFailedWorktreeRemovalRecord } from '../../../workspaces/removal/worktree-removal-table'
import { captureWorktreeGraphMutationFence } from '../../../workspaces/removal/worktree-graph-mutation-fence'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../../../workspaces/removal/died-worktree-add-lock'
import { assertNestedWorktreeRemovalApproval } from '../../../workspaces/removal/nested-worktree-removal-plan'
import { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { cleanupStoredWorktreeCompanions } from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'
import { resolveWorktreeRemovalHomeForHost } from '../../../workspaces/removal/worktree-removal-execution-host-route'
import { getEffectiveHooks, runHook } from '../../../workspace-hooks/hooks'
import type { ArchiveHookOverride } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { cleanupUnusedWorktreePushTargetRemote, notifyWorktreesChanged } from '../worktree-remote'
import { invalidateAuthorizedRootsCache } from './registered-worktree-roots-cache'
import { formatWorktreeRemovalError } from '../paths/worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import { rememberPreservedBranchCleanupTarget } from './preserved-branch-cleanup'
import { removeDeletedCheckoutMetadataAndTransientState } from './worktree-removal-ownership'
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
  const prelistedMutationFence = await captureWorktreeGraphMutationFence(
    repo.path,
    worktreePath,
    localWorktreeGitOptions
  )
  const registeredWorktrees = hasLocalWorktreeGitOptions
    ? await listVisibleWorktreeGraphStrict(repo.path, localWorktreeGitOptions)
    : await listVisibleWorktreeGraphStrict(repo.path)
  const removedMeta = resolveWorktreeRemovalMetadata(store, repoId, args.worktreeId, removalHostId)
  const removedPushTarget = removedMeta?.pushTarget
  const { worktree: registeredWorktree, unlocked: releasedDiedAddLock } =
    await findRegisteredWorktreeReleasingDiedAddLock(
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

  // Stale registrations have no checkout to archive; missing cwd must not block metadata cleanup.
  if (
    !usesNativeWindowsRemoval(canonicalWorktreePath, localWorktreeGitOptions) &&
    ((await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions)) ||
      (args.force === true &&
        process.platform === 'win32' &&
        (isWindowsAbsolutePathLike(canonicalWorktreePath) || !!localWorktreeGitOptions.wslDistro) &&
        removedMeta &&
        (await isAlreadyRemovedWorktreePath(canonicalWorktreePath, localWorktreeGitOptions))))
  ) {
    const removalResult = await removeStaleLocalWorktreeRegistration({
      canonicalWorktreePath,
      repoPath: repo.path,
      localWorktreeGitOptions,
      registeredWorktree,
      deleteBranch
    })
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
    invalidateAuthorizedRootsCache()
    notifyWorktreesChanged(mainWindow, repoId)
    return removalResult ?? {}
  }

  const hooks = getEffectiveHooks(repo)

  const archiveScript = hooks?.scripts.archive

  // Archive failure must refuse before PTY teardown or checkout deletion (#19334).
  let archiveHookRan = false
  let archiveHookOverride: ArchiveHookOverride | undefined
  if (
    archiveScript &&
    !args.skipArchive &&
    !(await nativeWindowsMarkerMissing(canonicalWorktreePath, localWorktreeGitOptions)) &&
    !(await isCheckoutMarkerAbsentForArchiveHook(canonicalWorktreePath, localWorktreeGitOptions))
  ) {
    archiveHookRan = true
    await withWorktreeRemoveStageSpan('archive_hook', 'local', async () => {
      const result = await runHook(
        'archive',
        canonicalWorktreePath,
        repo,
        undefined,
        localWorktreeGitOptions,
        { identity: { worktreeId: args.worktreeId } }
      )
      archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
        worktreePath: canonicalWorktreePath,
        result,
        allowFailure: args.allowFailedArchiveHook === true
      })
    })
  }

  // Reuse the pre-hook listing only when neither an archive hook nor a died-add unlock touched Git.
  const canReusePrelisted = !archiveHookRan && !releasedDiedAddLock
  const result = await removeRegisteredLocalWorktree(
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
    canReusePrelisted ? prelistedMutationFence : undefined
  )
  return archiveHookOverride ? { ...result, archiveHookOverride } : result
}
