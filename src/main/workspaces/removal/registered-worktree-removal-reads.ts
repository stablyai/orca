import { lstat } from 'node:fs/promises'
import type { Repo } from '#shared/repository/repo-types'
import { findExistingWorktreeSymlinkPaths } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  gitExecOptions,
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  type WorktreeRemovalPreflightOptions
} from '../../git/worktrees/worktree-operation-options'
import { ensureCheckoutDeletable } from '../../filesystem/undeletable-folder'
import { hasLinkedWorktreeSubmoduleStore } from '../../git/worktrees/removal/prunable-worktree-registration-removal'
import {
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
} from '#shared/worktree/removal/removal'
import { isOrphanCompatiblePreflightError } from '../paths/worktree-logic'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  authorizeWindowsCheckout,
  usesNativeWindowsRemoval
} from '../../git/worktrees/removal/windows-worktree-removal'
import {
  WorktreeStatusRefusal,
  assertWorktreeCleanForRemoval
} from '../../git/worktrees/removal/worktree-removal-preflight'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  readCheckoutMarkerState,
  type AcceptedCheckoutGuard
} from './worktree-removal-gitdir-identity'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'
import type { GitWorktreeInfo } from '#shared/worktree/types'

/** A present `.git` marker proves the folder is there and pins which checkout the removal accepted. */
export async function probeForcedWslCheckout(
  worktreePath: string,
  options: LocalProjectWorktreeGitOptions
): Promise<
  { alreadyRemoved: boolean; accepted?: Pick<AcceptedCheckoutGuard, 'gitdir'> } | undefined
> {
  if (
    process.platform !== 'win32' ||
    usesNativeWindowsRemoval(worktreePath, options) ||
    !(isWindowsAbsolutePathLike(worktreePath) || options.wslDistro)
  ) {
    return undefined
  }
  const marker = await readCheckoutMarkerState(worktreePath, {
    ...options,
    recognizeAnnexLink: true
  }).catch(() => null)
  return marker?.kind === 'file'
    ? { alreadyRemoved: false, accepted: { gitdir: marker.identity } }
    : { alreadyRemoved: await isAlreadyRemovedWorktreePath(worktreePath, options) }
}

function valueOf<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') {
    throw result.reason
  }
  return result.value
}

type RegisteredWorktreeRemovalReads = {
  worktrees: readonly GitWorktreeInfo[]
  /** Throws the read's own refusal, so the caller keeps deciding in order: listing, lock, identity, submodules. */
  guard: () => AcceptedCheckoutGuard
  /** Set when a forced removal's submodule check already ran. */
  forcedCheck?: () => void
}

/** The preflight's independent reads. In WSL each is a wsl.exe start, so they overlap. */
export async function readRegisteredWorktreeForRemoval(args: {
  repoPath: string
  worktreePath: string
  force: boolean
  discardSubmoduleWork: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  accepted?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  mounts: Promise<string[]>
  prelistedWorktrees?: readonly GitWorktreeInfo[]
}): Promise<RegisteredWorktreeRemovalReads> {
  const { repoPath, worktreePath, localOptions, hasLocalOptions } = args
  const checksForced = args.force && !usesNativeWindowsRemoval(worktreePath, localOptions)
  const capture = captureAcceptedCheckoutGuard(
    worktreePath,
    { ...localOptions, recognizeAnnexLink: true },
    args.accepted
  )
  const checkForced = async () => {
    // A submodule's folder may be a drive that no longer answers.
    await ensureCheckoutDeletable(worktreePath, { mounts: args.mounts, skipFolders: true })
    await assertWorktreeCleanForRemoval(worktreePath, true, {
      ...(hasLocalOptions ? localOptions : {}),
      ...(args.discardSubmoduleWork ? { discardSubmoduleWork: true } : {})
    })
  }
  const [worktrees, guard, forcedCheck] = await Promise.allSettled([
    args.prelistedWorktrees ??
      (hasLocalOptions
        ? listWorktreesStrict(repoPath, localOptions)
        : listWorktreesStrict(repoPath)),
    capture,
    // Unpinned, a replacement could be accepted after the check passed on the checkout it replaced.
    checksForced ? (args.accepted ? checkForced() : capture.then(checkForced)) : undefined
  ])
  return {
    worktrees: valueOf(worktrees),
    guard: () => valueOf(guard),
    ...(checksForced ? { forcedCheck: () => valueOf(forcedCheck) } : {})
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
        !(force && discardSubmoduleWork) &&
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
    if (
      error instanceof CheckoutIdentityRefusal ||
      error instanceof WorktreeStatusRefusal ||
      !isOrphanCompatiblePreflightError(error)
    ) {
      throw error
    }
    // Git may discover orphaning after preflight; recursive fallback still requires strict PTY teardown.
  }
}

export function readIgnoredWorktreeLinks(
  repo: Repo,
  path: string,
  paths: readonly string[],
  options: LocalProjectWorktreeGitOptions
): Promise<string[]> {
  return findExistingWorktreeSymlinkPaths(path, paths, {
    ...options,
    removalRepo: repo,
    excludeTracked: (links) => untrackedWorktreeLinks(path, links, options)
  })
}

// Git removes tracked links itself. Detaching one first would dirty a clean checkout.
export async function untrackedWorktreeLinks(
  path: string,
  links: readonly string[],
  options: LocalProjectWorktreeGitOptions
): Promise<string[]> {
  // A Windows junction can be absent from ls-files --others even when it must be detached.
  let tracked: Set<string>
  try {
    const { stdout } = await gitExecFileAsync(
      ['ls-files', '-t', '-z', '--cached', '--', ...links.map((name) => `:(icase,literal)${name}`)],
      { ...gitExecOptions(path, options), timeout: WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS }
    )
    if (!stdout) {
      return [...links]
    }
    // A junction can own indexed files below its root even when it has no index entry itself.
    const candidates = new Set(links.map((link) => link.toLowerCase()))
    tracked = new Set()
    for (const row of stdout.split('\0')) {
      const name = row.slice(2)
      for (let end = name.length; end > 0; end = name.lastIndexOf('/', end - 1)) {
        // Skip-worktree descendants do not occupy a sparse checkout. An exact entry still owns its path.
        if (end < name.length && row.startsWith('S ')) {
          break
        }
        const prefix = name.slice(0, end)
        if (candidates.has(prefix.toLowerCase())) {
          tracked.add(prefix)
        }
      }
    }
  } catch (error) {
    if (isOrphanCompatiblePreflightError(error)) {
      return []
    }
    throw error
  }

  const unmatched = links.filter((link) => !tracked.has(link))
  if (!unmatched.length) {
    return unmatched
  }

  // The volume can be case-sensitive even when Git matched the other spelling.
  const root = resolveWorktreeHostPath(path, options) ?? path
  const spellings = new Map(Array.from(tracked, (name) => [name.toLowerCase(), name]))
  const distinct = await mapWithConcurrency(unmatched, 8, async (link) => {
    const indexed = spellings.get(link.toLowerCase())
    if (!indexed) {
      return true
    }
    try {
      const [actual, cached] = await Promise.all([
        lstat(join(root, link), { bigint: true }),
        lstat(join(root, indexed), { bigint: true })
      ])
      return actual.dev !== cached.dev || actual.ino !== cached.ino
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return true
      }
      throw error
    }
  })
  return unmatched.filter((_, index) => distinct[index])
}
