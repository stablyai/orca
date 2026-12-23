import {
  assertAcceptedMarkerPresent,
  checkRegistrationBeforeTeardown,
  probeWorktreeLock,
  refreshRemovalRegistration
} from '../../../workspaces/removal/worktree-removal-lock'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ArchiveHookOverride } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import type { ArchiveProjectStore } from '../../../workspace-hooks/archive-project-env'
import { runHook } from '../../../workspace-hooks/hooks'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  createLockedWorktreeRemovalError,
  differentCheckoutAtPathError,
  unconfirmedCheckoutAtPathError,
  PreflightWorktreeLockError,
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
} from '../../../../shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { readRegisteredWorktreeForRemoval } from './registered-worktree-removal-reads'
import { findExistingWorktreeSymlinkPaths } from '../../../git/worktrees/content-paths/worktree-symlink-detection'
import { hasLinkedWorktreeSubmoduleStore } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import {
  authorizeWindowsCheckout,
  nativeWindowsMarkerMissing,
  usesNativeWindowsRemoval
} from '../../../git/worktrees/removal/windows-worktree-removal'
import {
  assertWorktreeCleanForRemoval,
  WorktreeStatusRefusal
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import type { WorktreeRemovalPreflightOptions } from '../../../git/worktrees/worktree-operation-options'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  isAcceptedMarkerStillPresent,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { assertGitCanRemoveMarker } from '../../../workspaces/removal/symlinked-git-marker'
import { removeWorktreeLinkedPaths } from '../linked-paths/worktree-symlinks'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import { findRegisteredDeletableWorktree } from '../../../workspaces/removal/worktree-removal-safety'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError
} from '../paths/worktree-logic'
import { staleExistingWorktreeGuidance } from '../../../workspaces/removal/local-worktree-removal-recovery'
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
  force: boolean,
  canSkip = false
): Promise<void> {
  assertPreflightUnlocked(await refreshRemovalRegistration(repo, path, options), force, canSkip)
  if (!(await isAlreadyRemovedWorktreePath(path, options))) {
    throw new Error(staleExistingWorktreeGuidance(path))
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
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  verifyInstance?: () => void
}): Promise<ArchiveHookOverride | undefined> {
  const { repo, registeredWorktree, localOptions } = args
  const path = registeredWorktree.path
  const markerOptions = { ...localOptions, recognizeAnnexLink: true }
  const accepted = args.checkoutGuard ?? (await captureAcceptedCheckoutGuard(path, markerOptions))
  const result = await runHook('archive', path, repo, undefined, localOptions, {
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
    allowFailure: args.allowFailure
  })
}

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
  canSkipLocked?: boolean
  beforeUnlockCheck?: (refreshed: GitWorktreeInfo) => void
  /** Only directly after listing, before any hook, filesystem access or wait. */
  prelistedWorktrees?: readonly GitWorktreeInfo[]
}): Promise<{
  refreshed: GitWorktreeInfo
  guard: AcceptedCheckoutGuard
  markerMissing: boolean
  verifyUnlocked: () => Promise<void>
  removeLinkedPaths: () => Promise<void>
} | null> {
  const { repo, registeredWorktree, force, localOptions, hasLocalOptions, linkedPaths } = args
  const { discardSubmoduleWork = false } = args
  const canonicalWorktreePath = registeredWorktree.path
  const { worktrees: refreshedWorktrees, ...reads } = await readRegisteredWorktreeForRemoval({
    repoPath: repo.path,
    worktreePath: canonicalWorktreePath,
    force,
    discardSubmoduleWork,
    localOptions,
    hasLocalOptions,
    accepted: args.checkoutGuard,
    prelistedWorktrees: args.prelistedWorktrees
  })
  const refreshed = findRegisteredDeletableWorktree(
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
  args.beforeUnlockCheck?.(refreshed)
  // After a hook has run, even a lock refusal must report failure instead of a clean skip.
  assertPreflightUnlocked(refreshed, force, args.canSkipLocked)
  const guard = reads.guard()
  // After the archive hook had its chance to restore the gitdir file, before any teardown.
  assertGitCanRemoveMarker(canonicalWorktreePath, guard.gitdir)
  const ignoredLinkedPaths = force
    ? []
    : await findExistingWorktreeSymlinkPaths(canonicalWorktreePath, linkedPaths, localOptions)
  const markerMissing = await nativeWindowsMarkerMissing(canonicalWorktreePath, localOptions)
  await assertRegisteredLocalWorktreePreflight(
    repo.path,
    canonicalWorktreePath,
    refreshed,
    force,
    localOptions,
    hasLocalOptions,
    ignoredLinkedPaths,
    markerMissing,
    guard.markerOptions,
    discardSubmoduleWork,
    reads.forcedCheck
  )
  return {
    refreshed,
    guard,
    markerMissing,
    verifyUnlocked: async () => {
      const current = await checkRegistrationBeforeTeardown(repo, refreshed, guard, localOptions)
      assertPreflightUnlocked(current, force, args.canSkipLocked)
    },
    removeLinkedPaths: () =>
      removeVerifiedWorktreeLinkedPaths(
        canonicalWorktreePath,
        linkedPaths,
        guard,
        markerMissing,
        localOptions
      )
  }
}

export async function assertRegisteredLocalWorktreePreflight(
  repoPath: string,
  canonicalWorktreePath: string,
  worktree: GitWorktreeInfo,
  force: boolean,
  localOptions: LocalProjectWorktreeGitOptions,
  hasLocalOptions: boolean,
  ignoredLinkedPaths: readonly string[],
  markerMissing: boolean,
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {},
  discardSubmoduleWork = false,
  forcedCheck?: () => void
): Promise<void> {
  try {
    if (markerOptions.forbidAnyMarker) {
      // A dead markerless worktree's admin directory can still hold initialized submodule repositories.
      if (
        !discardSubmoduleWork &&
        (await hasLinkedWorktreeSubmoduleStore(repoPath, canonicalWorktreePath, localOptions))
      ) {
        throw new Error(SUBMODULE_REMOVAL_REFUSAL)
      }
      return
    }
    if (usesNativeWindowsRemoval(canonicalWorktreePath, localOptions)) {
      await authorizeWindowsCheckout(
        repoPath,
        canonicalWorktreePath,
        force,
        {
          ...localOptions,
          ...markerOptions,
          knownRemovedWorktree: worktree,
          ignoredUntrackedPaths: ignoredLinkedPaths,
          discardSubmoduleWork
        },
        true
      )
    } else if (forcedCheck) {
      forcedCheck()
    } else if (!markerMissing) {
      const preflightOptions: WorktreeRemovalPreflightOptions = {
        ...(hasLocalOptions ? localOptions : {}),
        ...(ignoredLinkedPaths.length > 0 ? { ignoredUntrackedPaths: ignoredLinkedPaths } : {}),
        ...(discardSubmoduleWork ? { discardSubmoduleWork: true } : {})
      }
      await (Object.keys(preflightOptions).length > 0
        ? assertWorktreeCleanForRemoval(canonicalWorktreePath, force, preflightOptions)
        : assertWorktreeCleanForRemoval(canonicalWorktreePath, force))
    }
  } catch (error) {
    // A refusal names the path, which may itself contain text the orphan classifier matches.
    if (error instanceof CheckoutIdentityRefusal) {
      throw error
    }
    if (error instanceof WorktreeStatusRefusal) {
      throw new Error(
        [error.message, canonicalWorktreePath, error.stdout?.trim()].filter(Boolean).join('\n')
      )
    }
    if (!isOrphanCompatiblePreflightError(error)) {
      throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, force))
    }
    // Git may discover orphaning after preflight; recursive fallback still requires strict PTY teardown.
  }
}

/** Unlink shared links only while the exact accepted `.git` marker file still proves checkout ownership. */
export async function removeVerifiedWorktreeLinkedPaths(
  canonicalWorktreePath: string,
  linkedPaths: readonly string[],
  guard: AcceptedCheckoutGuard,
  markerMissing: boolean,
  localOptions: LocalProjectWorktreeGitOptions
): Promise<void> {
  if (
    !markerMissing &&
    !guard.markerOptions.forbidAnyMarker &&
    linkedPaths.length > 0 &&
    (await isAcceptedMarkerStillPresent(canonicalWorktreePath, guard.gitdir, localOptions))
  ) {
    await removeWorktreeLinkedPaths(canonicalWorktreePath, linkedPaths)
  }
}
