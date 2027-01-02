import type { Repo } from '#shared/repository/repo-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import {
  assertLocalWorktreeRemovalServed,
  assertWorktreeRemovalOnline
} from '../local-worktree-removal-admission'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { LocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { getWorktreeRemovalGitOptions } from '../worktree-removal-git-options'
import { listWorktreesStrict as listGitWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { resolveWorktreeRemovalMetadata } from '../worktree-removal-repo-owner'
import { shouldDeleteWorkspaceBranch } from '../should-delete-workspace-branch'
import {
  authorizeUnregisteredWindowsRemoval,
  usesNativeWindowsRemoval
} from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  isMissingPrunableWorktreeRegistration,
  isPrunableGitFileWorktree
} from '../worktree-prunable-git-file'
import { readCheckoutRootState } from '../worktree-removal-gitdir-identity'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../died-worktree-add-lock'
import { assertNestedWorktreeRemovalApproval } from '../nested-worktree-removal-plan'
import { assertNoOtherProjectInsideWorktree } from '../other-project-inside-worktree'
import { resolveWorktreeRemovalHomeForHost } from '../worktree-removal-execution-host-route'
import { readWorktreeRemovalConfig } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { removeFolderWorkspace } from './remove-folder-workspace'
import { removeUnregisteredWorktree } from './remove-unregistered-worktree'
import { removeWorktreeWithoutCheckout } from './remove-worktree-without-checkout'
import { probeForcedWslCheckout } from '../registered-worktree-removal-reads'
import { captureArchiveHookCheckoutGuard } from './archive-hook-checkout-guard'
import { assertShownCheckout } from '../shown-checkout'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import {
  assertPreflightUnlocked,
  runRegisteredArchiveHook
} from '../registered-local-worktree-preflight'
import { removeRegisteredLocalWorktree } from './remove-registered-local-worktree'
import { retryFailedLocalWorktreeRemoval } from './retry-failed-local-worktree-removal'
import { retryFailedRemovalUnlessRegistered } from '../worktree-removal-leftover'

// Desktop IPC flow only; the runtime has its own in runtime/workspaces/removal/managed-worktree-removal.ts.
export async function executeWorktreeRemoval(
  context: WorktreeRemovalContext,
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
  const { store } = context
  assertLocalWorktreeRemovalServed(repo, repoId, removalHostId)
  const localWorktreeGitOptions = getWorktreeRemovalGitOptions(store, repo, worktreePath)
  const hasLocalWorktreeGitOptions = Object.keys(localWorktreeGitOptions).length > 0
  // Resolve hooks and shared link paths before listing worktrees so no async I/O runs between listing and preflight.
  const { hooks, assertArchiveApproved, archiveUnreadable, linkedPaths, archiveOnlyInCheckout } =
    await readWorktreeRemovalConfig(repo, worktreePath)
  const registeredWorktrees = await listGitWorktreesStrict(
    repo.path,
    hasLocalWorktreeGitOptions ? localWorktreeGitOptions : undefined
  )
  const removedMeta = resolveWorktreeRemovalMetadata(store, repoId, args.worktreeId, removalHostId)
  const registeredWorktree = await findRegisteredWorktreeReleasingDiedAddLock(
    repo.path,
    worktreePath,
    registeredWorktrees,
    resolveWorktreeRemovalHomeForHost(removalHostId),
    localWorktreeGitOptions
  )
  await assertNoOtherProjectInsideWorktree(store, repoId, worktreePath)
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
    return removeUnregisteredWorktree({
      context,
      args,
      repo,
      repoId,
      worktreePath,
      removalHostId,
      registeredWorktrees,
      removedMeta,
      localWorktreeGitOptions
    })
  }
  const deleteBranch = shouldDeleteWorkspaceBranch(removedMeta)

  assertPreflightUnlocked(registeredWorktree, args.force ?? false)

  const missingPrunableRegistration =
    args.requireMissingCheckout === true &&
    (await isMissingPrunableWorktreeRegistration(
      registeredWorktree,
      repo.path,
      localWorktreeGitOptions
    ))
  if (args.requireMissingCheckout === true && !missingPrunableRegistration) {
    return { replacementCheckoutAtPath: true, replacementCheckoutUnconfirmed: true }
  }

  // Stale registrations have no checkout to archive; missing cwd must not block metadata cleanup.
  const prunableGitFile =
    !missingPrunableRegistration &&
    !usesNativeWindowsRemoval(registeredWorktree.path, localWorktreeGitOptions) &&
    (await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions))
  const forcedProbe =
    args.force && removedMeta && !missingPrunableRegistration && !prunableGitFile
      ? await probeForcedWslCheckout(registeredWorktree.path, localWorktreeGitOptions)
      : undefined
  if (missingPrunableRegistration || prunableGitFile || forcedProbe?.alreadyRemoved) {
    return removeWorktreeWithoutCheckout({
      context,
      args,
      repo,
      repoId,
      registeredWorktree,
      removalHostId,
      removedMeta,
      localWorktreeGitOptions,
      deleteBranch
    })
  }

  const assertShown = () =>
    assertShownCheckout(
      repo.path,
      registeredWorktree.path,
      args.shownCheckoutId,
      localWorktreeGitOptions,
      () => notifyWorktreesChanged(context.mainWindow, repoId)
    )
  // Archive failure must refuse before PTY teardown or checkout deletion (#19334).
  const willCheckOrRunArchiveHook = Boolean(hooks?.scripts.archive && !args.skipArchive)
  if (
    archiveUnreadable &&
    !args.skipArchive &&
    (await captureArchiveHookCheckoutGuard(registeredWorktree.path, localWorktreeGitOptions))
  ) {
    assertArchiveApproved(args.approvedArchiveHash)
  }
  const archiveHookOutcome: ArchiveHookOutcome = hooks?.scripts.archive
    ? await runArchiveHookBeforeRemoval(
        { registeredWorktree, repo, hooks, projectStore: store },
        assertArchiveApproved,
        args,
        localWorktreeGitOptions,
        assertShown
      )
    : archiveOnlyInCheckout
      ? { archiveHookSkipped: { reason: 'checkout-only' } }
      : {}
  // Reuse the initial listing only when zero async I/O or Git mutations ran since it returned.
  const canReusePrelisted =
    registeredWorktrees.includes(registeredWorktree) &&
    registeredWorktree.prunable !== true &&
    !(args.force === true && process.platform === 'win32') &&
    !willCheckOrRunArchiveHook &&
    !removedMeta?.taskFolderMembers &&
    !args.expectedCheckout
  return removeRegisteredLocalWorktree({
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
    prelistedWorktrees: canReusePrelisted ? registeredWorktrees : undefined,
    archiveHookOutcome,
    preloadedLinkedPaths:
      archiveHookOutcome.archiveHookRan || archiveHookOutcome.archiveHookOverride
        ? undefined
        : linkedPaths,
    // A hook may rewrite the marker, so only a removal without one keeps the earlier pin.
    checkoutGuard: willCheckOrRunArchiveHook ? undefined : forcedProbe?.accepted,
    assertShown
  })
}

type ArchiveHookOutcome = Pick<
  RemoveWorktreeResult,
  'archiveHookOverride' | 'archiveHookRan' | 'archiveHookSkipped'
>

/** Throws when the hook fails and the caller did not allow that. */
async function runArchiveHookBeforeRemoval(
  hook: Pick<
    Parameters<typeof runRegisteredArchiveHook>[0],
    'registeredWorktree' | 'repo' | 'hooks' | 'projectStore'
  >,
  assertApproved: (approvedArchiveHash: string | undefined) => void,
  args: RemoveWorktreeArgs,
  localOptions: LocalProjectWorktreeGitOptions,
  assertShown: () => Promise<void>
): Promise<ArchiveHookOutcome> {
  if (args.skipArchive) {
    return { archiveHookSkipped: { reason: 'skipped' } }
  }
  const checkoutGuard = await captureArchiveHookCheckoutGuard(
    hook.registeredWorktree.path,
    localOptions
  )
  if (!checkoutGuard) {
    return { archiveHookSkipped: { reason: 'checkout-missing' } }
  }
  await assertShown()
  assertApproved(args.approvedArchiveHash)
  const archiveHookOverride = await withWorktreeRemoveStageSpan('archive_hook', 'local', () =>
    runRegisteredArchiveHook({
      ...hook,
      localOptions,
      worktreeId: args.worktreeId,
      allowFailure: args.allowFailedArchiveHook === true,
      checkoutGuard
    })
  )
  return archiveHookOverride ? { archiveHookOverride } : { archiveHookRan: true }
}
