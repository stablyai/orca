import { join } from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS } from '../../git/worktrees/worktree-operation-options'
import {
  assertWorktreeAdminHasNoSubmodules,
  resolveLinkedWorktreeAdminDir
} from '../../git/worktrees/removal/missing-worktree-registration-removal'
import { readAdminRefFile } from '#shared/git/worktrees/git-worktree-ref-reader'
import { resolveGitDir } from '../../git/source-control/resolve-git-dir'
import {
  readCheckedOutBranchRef,
  readWorktreeAdminHead
} from '../../git/worktrees/catalog/worktree-list-reader'
import {
  assertAcceptedMarkerPresent,
  checkRegistrationBeforeTeardown,
  probeWorktreeLock,
  refreshRemovalRegistration
} from './worktree-removal-lock'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ArchiveHookOverride } from '#shared/worktree/removal/archive-hook-removal-gate'
import type { ArchiveProjectStore } from '../../workspace-hooks/archive-project-env'
import { readFinderCleanupRootId } from '../../filesystem/host-tree-removal'
import { runHook } from '../../workspace-hooks/hooks'
import { gateWorktreeRemovalOnArchiveHook } from './worktree-archive-hook-gate'
import type { Repo } from '#shared/repository/repo-types'
import {
  createLockedWorktreeRemovalError,
  differentCheckoutAtPathError,
  unconfirmedCheckoutAtPathError,
  PreflightWorktreeLockError,
  WorktreePreflightRefusal,
  SUBMODULE_REMOVAL_REFUSAL,
  CheckoutIdentityRefusal
} from '#shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  assertRegisteredLocalWorktreePreflight,
  readRegisteredWorktreeForRemoval,
  readIgnoredWorktreeLinks,
  untrackedWorktreeLinks
} from './registered-worktree-removal-reads'
import { findExistingWorktreeSymlinkPaths } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import { nativeWindowsMarkerMissing } from '../../git/worktrees/removal/windows-worktree-removal'
import { WorktreeStatusRefusal } from '../../git/worktrees/removal/worktree-removal-preflight'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  isAcceptedMarkerStillPresent,
  type AcceptedCheckoutGuard
} from './worktree-removal-gitdir-identity'
import { hasLinkedWorktreeSubmoduleStore } from '../../git/worktrees/removal/prunable-worktree-registration-removal'
import { assertGitCanRemoveMarker } from './symlinked-git-marker'
import {
  removeWorktreeLinkedPaths,
  restoreWorktreeLinkedPaths,
  type RemovedWorktreeLink
} from '../linked-paths/worktree-symlinks'
import { ensureCheckoutDeletable, readMountPoints } from '../../filesystem/undeletable-folder'
import { worktreeRemovalLifetime } from './worktree-removal-lifetime'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import {
  assertNoNestedRegisteredWorktree,
  assertRegisteredCheckoutUnchanged,
  findRegisteredDeletableWorktree,
  isWorktreePathMissing
} from './worktree-removal-safety'
import { formatWorktreeRemovalError } from '../paths/worktree-logic'
import { staleExistingWorktreeGuidance } from './local-worktree-removal-recovery'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'

export function assertPreflightUnlocked(
  row: GitWorktreeInfo,
  force: boolean,
  canSkip = false
): void {
  if (row.locked) {
    const error = createLockedWorktreeRemovalError(row.lockReason)
    const message = formatWorktreeRemovalError(error, row.path, force)
    throw canSkip ? new PreflightWorktreeLockError(message) : new Error(message)
  }
}

export async function verifyStaleRemoval(
  repo: Repo,
  path: string,
  options: LocalProjectWorktreeGitOptions,
  {
    force,
    canSkip,
    discardSubmoduleWork
  }: { force: boolean; canSkip?: boolean; discardSubmoduleWork?: boolean }
): Promise<void> {
  assertPreflightUnlocked(await refreshRemovalRegistration(repo, path, options), force, canSkip)
  if (!(await isAlreadyRemovedWorktreePath(path, options))) {
    throw new Error(staleExistingWorktreeGuidance(path))
  }
  if (
    !(force && discardSubmoduleWork) &&
    (await hasLinkedWorktreeSubmoduleStore(repo.path, path, options))
  ) {
    throw new Error(SUBMODULE_REMOVAL_REFUSAL)
  }
}

export async function runRegisteredArchiveHook(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  worktreeId: string
  localOptions?: LocalProjectWorktreeGitOptions
  hooks: OrcaHooks
  projectStore: ArchiveProjectStore
  allowFailure: boolean
  onNonBlockingFailure?: Parameters<
    typeof gateWorktreeRemovalOnArchiveHook
  >[0]['onNonBlockingFailure']
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  verifyInstance?: () => void
}): Promise<ArchiveHookOverride | undefined> {
  const { repo, registeredWorktree, localOptions } = args
  const path = registeredWorktree.path
  const markerOptions = { ...localOptions, recognizeAnnexLink: true }
  const accepted = args.checkoutGuard ?? (await captureAcceptedCheckoutGuard(path, markerOptions))
  const result = await runHook('archive', path, repo, undefined, localOptions, {
    requireStoppedOnTimeout: args.allowFailure || !!args.onNonBlockingFailure,
    identity: { worktreeId: args.worktreeId },
    hooks: args.hooks,
    projectStore: args.projectStore,
    verifyCheckout: async () => {
      const guard = await captureAcceptedCheckoutGuard(path, markerOptions, accepted)
      const initialProbe = await probeWorktreeLock(
        repo,
        registeredWorktree,
        guard.gitdir,
        markerOptions
      )
      let verifiedMarker = initialProbe.status === 'unlocked' ? initialProbe.marker : undefined
      if (initialProbe.status !== 'unlocked') {
        const current = await refreshRemovalRegistration(repo, path, localOptions)
        const refreshedProbe = current.locked
          ? ({ status: 'locked' } as const)
          : await probeWorktreeLock(repo, current, guard.gitdir, markerOptions)
        if (refreshedProbe.status === 'locked') {
          throw new PreflightWorktreeLockError(
            createLockedWorktreeRemovalError(current.lockReason).message
          )
        }
        // Another repo may now own this path while the old repo still lists it as unlocked.
        if (refreshedProbe.status === 'unknown') {
          throw unconfirmedCheckoutAtPathError(path)
        }
        verifiedMarker = refreshedProbe.marker
      }
      if (verifiedMarker !== undefined) {
        assertAcceptedMarkerPresent(path, verifiedMarker, guard.gitdir)
      } else if (!(await isAcceptedMarkerStillPresent(path, guard.gitdir, markerOptions))) {
        throw differentCheckoutAtPathError(path)
      }
      args.verifyInstance?.()
    }
  })
  return gateWorktreeRemovalOnArchiveHook({
    worktreePath: path,
    result,
    onNonBlockingFailure: args.onNonBlockingFailure,
    allowFailure: args.allowFailure
  })
}

export function removalPreflightError(
  error: unknown,
  path: string,
  options: { force: boolean; beforeArchiveHook?: boolean }
): Error {
  if (error instanceof CheckoutIdentityRefusal) {
    return error
  }
  const message =
    error instanceof WorktreeStatusRefusal
      ? [error.message, path, error.stdout?.trim()].filter(Boolean).join('\n')
      : formatWorktreeRemovalError(error, path, options.force)
  // A refusal after an archive hook cannot prove the checkout was untouched.
  return options.beforeArchiveHook ? new WorktreePreflightRefusal(message) : new Error(message)
}

type RemovalGate = { finish: (removed: boolean) => Promise<void> }

/** Null when the checkout and its Git row are already gone, e.g. the archive hook removed them. */
export async function prepareRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  force: boolean
  discardSubmoduleWork?: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  linkedPaths: readonly string[]
  validatedRow?: GitWorktreeInfo
  canSkipLocked?: boolean
  /** The archive script may still unmount a drive or make protected folders deletable. */
  beforeArchive?: boolean
  verifyCompanions?: (mounts?: Promise<string[]>) => Promise<void>
  /** The mount list this delete already read for its companions. */
  mounts?: Promise<string[]>
  /** Runs once the checkout guard is taken, so what it accepts stays pinned until deletion. */
  beforeUnlockCheck?: (refreshed: GitWorktreeInfo) => Promise<void>
  /** Only directly after listing, before any hook, filesystem access or wait. */
  prelistedWorktrees?: readonly GitWorktreeInfo[]
}): Promise<{
  refreshed: GitWorktreeInfo
  guard: AcceptedCheckoutGuard
  checkoutRootId?: string
  verifyBeforeDelete: (signal?: AbortSignal) => Promise<void>
  markerMissing: boolean
  verifyUnlocked: () => Promise<void>
  removeLinkedPaths: () => Promise<void>
  /** Puts unlinked paths back before the gate reopens a kept checkout. A delete stopped by a quit resumes, so its links stay out. */
  restoreLinksOnRefusal: (gate: RemovalGate) => RemovalGate
} | null> {
  const { repo, registeredWorktree, force, localOptions, hasLocalOptions, linkedPaths } = args
  const discardSubmoduleWork = force && args.discardSubmoduleWork === true
  const mounts = args.mounts ?? readMountPoints()
  await args.verifyCompanions?.(mounts)
  const canonicalWorktreePath = registeredWorktree.path
  const rootId =
    process.platform === 'darwin' ? await readFinderCleanupRootId(canonicalWorktreePath) : undefined
  const { worktrees: refreshedWorktrees, ...reads } = await readRegisteredWorktreeForRemoval({
    repoPath: repo.path,
    worktreePath: canonicalWorktreePath,
    force,
    discardSubmoduleWork,
    localOptions,
    hasLocalOptions,
    accepted: args.checkoutGuard,
    mounts,
    prelistedWorktrees: args.prelistedWorktrees
  })
  const refreshed =
    args.validatedRow ??
    findRegisteredDeletableWorktree(
      repo.path,
      canonicalWorktreePath,
      refreshedWorktrees,
      CLIENT_REMOVAL_HOME
    )
  if (!refreshed) {
    const { branch, head } = registeredWorktree
    // A row still on this branch (or, when detached, at this commit) means the worktree moved.
    if (
      !refreshedWorktrees.some(
        (worktree) => worktree.branch === branch && (branch !== '' || worktree.head === head)
      ) &&
      (await isAlreadyRemovedWorktreePath(canonicalWorktreePath, localOptions))
    ) {
      return null
    }
    throw new Error(
      `Worktree registration changed during deletion: ${canonicalWorktreePath}. Retry deletion.`
    )
  }
  await args.beforeUnlockCheck?.(refreshed)
  // After a hook has run, even a lock refusal must report failure instead of a clean skip.
  assertPreflightUnlocked(refreshed, force, args.canSkipLocked)
  const guard = reads.guard()
  // After the archive hook had its chance to restore the gitdir file, before any teardown.
  assertGitCanRemoveMarker(canonicalWorktreePath, guard.gitdir)
  const markerMissing = await nativeWindowsMarkerMissing(canonicalWorktreePath, localOptions)
  const ignoredLinkedPaths =
    force || markerMissing || guard.markerOptions.forbidAnyMarker
      ? []
      : await readIgnoredWorktreeLinks(repo, canonicalWorktreePath, linkedPaths, localOptions)
  const preflight = (markerOptions = guard.markerOptions, forcedCheck?: () => void) =>
    assertRegisteredLocalWorktreePreflight(
      repo.path,
      canonicalWorktreePath,
      refreshed,
      force,
      localOptions,
      hasLocalOptions,
      ignoredLinkedPaths,
      markerMissing,
      markerOptions,
      discardSubmoduleWork,
      forcedCheck
    )
  // Without a marker only the Git entry goes; files stay, so their folders cannot block it.
  const deletesFiles = !args.beforeArchive && !guard.markerOptions.forbidAnyMarker
  try {
    // Before Git, whose status would wait on a drive that no longer answers.
    if (deletesFiles) {
      await ensureCheckoutDeletable(canonicalWorktreePath, { mounts, skipFolders: true })
    }
    await preflight(guard.markerOptions, reads.forcedCheck)
    if (deletesFiles) {
      await ensureCheckoutDeletable(canonicalWorktreePath, { mounts })
    }
  } catch (error) {
    throw removalPreflightError(error, canonicalWorktreePath, {
      force,
      beforeArchiveHook: args.canSkipLocked
    })
  }
  let removedLinks: RemovedWorktreeLink[] = []
  return {
    refreshed,
    guard,
    checkoutRootId:
      rootId && guard.gitdir && (await readFinderCleanupRootId(canonicalWorktreePath)) === rootId
        ? rootId
        : undefined,
    markerMissing,
    verifyUnlocked: async () => {
      const current = await checkRegistrationBeforeTeardown(repo, refreshed, guard, localOptions)
      assertPreflightUnlocked(current, force, args.canSkipLocked)
    },
    verifyBeforeDelete: async (signal) => {
      await args.verifyCompanions?.()
      const recheck = () =>
        captureAcceptedCheckoutGuard(
          canonicalWorktreePath,
          { ...localOptions, recognizeAnnexLink: true },
          guard
        )
      let current = await recheck()
      // A terminal may have written submodule work while stopping or waiting for the delete slot.
      if (force && !discardSubmoduleWork && current.gitdir !== undefined) {
        await preflight()
        current = await recheck()
      }
      if (current.markerOptions.forbidAnyMarker) {
        const options = { ...localOptions, signal, spawnOnWorkerThread: true }
        const { adminDir } = await resolveLinkedWorktreeAdminDir(repo.path, refreshed.path, options)
        if (adminDir) {
          await assertWorktreeAdminHasNoSubmodules(adminDir, force && discardSubmoduleWork, signal)
          // A moved checkout may still depend on this registration's index.
          if (!(await isWorktreePathMissing(join(adminDir, 'index.lock')))) {
            throw new CheckoutIdentityRefusal('The Git index is locked. Wait for Git and retry.')
          }
          if (!(await isWorktreePathMissing(join(adminDir, 'index')))) {
            // Git reports an all-zero HEAD for an unborn branch. Compare its index to an empty tree.
            const comparison = /^0+$/.test(refreshed.head)
              ? ['diff', '--ita-visible-in-index']
              : ['diff-index', 'HEAD']
            const diff = [...comparison, '--cached', '--quiet', '--ignore-submodules=none']
            await gitExecFileAsync(['--git-dir=.', ...diff, '--'], {
              ...options,
              cwd: adminDir,
              timeout: WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
            }).catch((error: unknown) => {
              signal?.throwIfAborted()
              throw new CheckoutIdentityRefusal(
                error instanceof Error && 'code' in error && error.code === 1
                  ? `Git still has staged changes for ${canonicalWorktreePath}. If you moved it, run git worktree repair in the new folder. If you deleted it, recover your work from ${adminDir}, then run git worktree remove for the original path from the main checkout.`
                  : `Orca could not check the Git index in ${adminDir}. Inspect the index and retry.`
              )
            })
          }
          const expected = refreshed.branch ? `ref: ${refreshed.branch}` : refreshed.head
          const head = await readWorktreeAdminHead(adminDir, options).catch(() => {
            signal?.throwIfAborted()
            throw unconfirmedCheckoutAtPathError(canonicalWorktreePath)
          })
          if (head === expected) {
            return assertNoNestedRegisteredWorktree(repo.path, canonicalWorktreePath, options)
          }
        }
        return assertRegisteredCheckoutUnchanged(repo.path, refreshed, options)
      }
      await assertNoNestedRegisteredWorktree(repo.path, canonicalWorktreePath, localOptions)
      // Detaching during teardown leaves the marker intact but skips detached-commit preservation.
      if (current.gitdir && refreshed.branch) {
        const gitDir = await resolveGitDir(canonicalWorktreePath, localOptions)
        const head = await readAdminRefFile(join(gitDir, 'HEAD')).catch(() => null)
        if (head?.kind === 'value' && head.value === `ref: ${refreshed.branch}`) {
          return
        }
        // Reftable checkouts can have a placeholder HEAD file. Let Git resolve it.
        const liveBranch = await readCheckedOutBranchRef(canonicalWorktreePath, localOptions)
        if (liveBranch !== refreshed.branch) {
          throw differentCheckoutAtPathError(canonicalWorktreePath)
        }
      }
    },
    removeLinkedPaths: async () => {
      removedLinks = await removeVerifiedWorktreeLinkedPaths(
        canonicalWorktreePath,
        force ? linkedPaths : ignoredLinkedPaths,
        guard,
        markerMissing,
        localOptions,
        force ? undefined : repo
      )
    },
    restoreLinksOnRefusal: (gate) => ({
      finish: async (removed) => {
        if (
          !removed &&
          removedLinks.length > 0 &&
          !worktreeRemovalLifetime.signal.aborted &&
          (await isAcceptedMarkerStillPresent(
            canonicalWorktreePath,
            guard.gitdir,
            localOptions
          ).catch(() => false))
        ) {
          await restoreWorktreeLinkedPaths(removedLinks)
        }
        await gate.finish(removed)
      }
    })
  }
}

/** Unlink shared links only while the exact accepted `.git` marker file still proves checkout ownership. */
async function removeVerifiedWorktreeLinkedPaths(
  canonicalWorktreePath: string,
  linkedPaths: readonly string[],
  guard: AcceptedCheckoutGuard,
  markerMissing: boolean,
  localOptions: LocalProjectWorktreeGitOptions,
  removalRepo?: Repo
): Promise<RemovedWorktreeLink[]> {
  if (
    !markerMissing &&
    !guard.markerOptions.forbidAnyMarker &&
    linkedPaths.length > 0 &&
    (await isAcceptedMarkerStillPresent(canonicalWorktreePath, guard.gitdir, localOptions))
  ) {
    if (!removalRepo) {
      return removeWorktreeLinkedPaths(canonicalWorktreePath, linkedPaths)
    }
    const untracked = await untrackedWorktreeLinks(canonicalWorktreePath, linkedPaths, localOptions)
    if (
      untracked.length &&
      (await isAcceptedMarkerStillPresent(canonicalWorktreePath, guard.gitdir, localOptions))
    ) {
      const current = await findExistingWorktreeSymlinkPaths(canonicalWorktreePath, untracked, {
        ...localOptions,
        removalRepo
      })
      return removeWorktreeLinkedPaths(canonicalWorktreePath, current)
    }
  }
  return []
}
