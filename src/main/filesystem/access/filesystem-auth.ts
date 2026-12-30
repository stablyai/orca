import { resolve, dirname, basename } from 'node:path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { lstatWithoutArchiveLock } from '../asar-transparent-fs'
import {
  realpathAcrossWslDriveMount,
  windowsFsPath
} from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '#shared/file-access/local-file-access'
import type { DeferredRootsRefresh } from './allowed-roots-cache'
import { getAllowedRoots } from './filesystem-allowed-roots'
import { assertWslBridgePathOnline } from '../../wsl/filesystem/wsl-unc-access-gate'
import { passiveReadBlockedByLink } from '../../wsl/filesystem/wsl-passive-link-read'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualExact,
  isDescendantOrEqualToAnyAsync,
  isENOENT,
  normalizeExistingPath
} from '../local-file-io/filesystem-path-containment'
import {
  ensureAuthorizedRootsCache,
  isPathAllowedByCanonicalRegisteredRoot,
  isRegisteredWorktreePath
} from '../../workspaces/authorized-roots/registered-worktree-roots-cache'

export const PATH_ACCESS_DENIED_MESSAGE = `${PATH_OUTSIDE_ALLOWED_DIRECTORIES}. If this blocks a legitimate workflow, please file a GitHub issue.`
/** Lazily share allowed roots across every check in one authorization. */
type AllowedRootsSnapshot = {
  refresh?: ResolveAuthorizedPathOptions['refresh']
  /** Roots whose own links may be followed; exact roots are excluded. */
  getCanonicalizable: () => Promise<readonly string[]>
  /** Matched as spelled only: the Unicode-identity fallback would stat through a swapped root link. */
  exactRoots: readonly string[]
}

function createAllowedRootsSnapshot(
  store: RuntimeStore,
  { extraRoots = [], exactRoots = [], refresh }: ResolveAuthorizedPathOptions
): AllowedRootsSnapshot {
  let roots: Promise<readonly string[]> | undefined
  const getCanonicalizable = () =>
    (roots ??= getAllowedRoots(store, refresh).then((found) => [...found, ...extraRoots]))
  return { getCanonicalizable, exactRoots, refresh }
}

export async function isPathAllowed(
  targetPath: string,
  store: RuntimeStore,
  allowedRoots?: AllowedRootsSnapshot
): Promise<boolean> {
  const resolvedTarget = resolve(targetPath)
  if (
    (allowedRoots?.exactRoots ?? []).some((root) => isDescendantOrEqualExact(resolvedTarget, root))
  ) {
    return true
  }
  return isDescendantOrEqualToAnyAsync(
    resolvedTarget,
    await (allowedRoots?.getCanonicalizable() ?? getAllowedRoots(store))
  )
}

export type ResolveAuthorizedPathOptions = {
  /** Rebuild outside a scarce read permit, then reauthorize from the current roots. */
  refresh?: DeferredRootsRefresh
  /** Canonicalize parents but preserve the leaf so delete/rename act on a symlink, not its destination. */
  preserveSymlink?: boolean
  /** Roots one caller owns outside the store (desktop: floating workspace; runtime: chat scratch). */
  extraRoots?: readonly string[]
  /** Roots that must contain the real target as spelled; a root later replaced by a link drops out. */
  exactRoots?: readonly string[]
}

export async function resolveAuthorizedPath(
  targetPath: string,
  store: RuntimeStore,
  options: ResolveAuthorizedPathOptions = {}
): Promise<string> {
  const resolvedTarget = resolve(targetPath)
  // An offline bridge project's files aren't read or written through the bridge.
  assertWslBridgePathOnline(resolvedTarget)
  // Reuse store-derived roots while fully checking each candidate.
  const allowedRoots = createAllowedRootsSnapshot(store, options)
  if (!(await isPathAllowedIncludingRegisteredWorktrees(resolvedTarget, store, { allowedRoots }))) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }

  if (options.preserveSymlink) {
    // Canonicalize the parent so ancestor symlinks can't redirect outside allowed roots, but keep the leaf so delete/rename act on the link itself.
    let realParent: string
    try {
      realParent = await realpathAcrossWslDriveMount(dirname(resolvedTarget))
    } catch (error) {
      if (isENOENT(error)) {
        return resolveAuthorizedMissingPath(resolvedTarget, store, allowedRoots)
      }
      throw error
    }
    const candidateTarget = resolve(realParent, basename(resolvedTarget))
    if (
      !(await isPathAllowedIncludingRegisteredWorktrees(candidateTarget, store, {
        canonicalSourcePath: resolvedTarget,
        allowedRoots
      }))
    ) {
      throw new Error(PATH_ACCESS_DENIED_MESSAGE)
    }
    return candidateTarget
  }

  options.refresh?.assertReadCurrent()
  const blocked = await passiveReadBlockedByLink(resolvedTarget)
  options.refresh?.assertReadCurrent()
  if (blocked) {
    // A link out of the allowed folders is refused as such; starting the distro would not help.
    const { target } = blocked
    const roots = [...allowedRoots.exactRoots, ...(await allowedRoots.getCanonicalizable())]
    const allowed =
      roots.some((root) => isPathInsideOrEqual(root, target)) ||
      (await isRegisteredWorktreePath(target, store))
    throw allowed ? blocked.refusal : new Error(PATH_ACCESS_DENIED_MESSAGE)
  }

  try {
    // Normalize Windows/WSL realpath output before comparing allow-list roots.
    const realTarget = resolve(await realpathAcrossWslDriveMount(resolvedTarget))
    if (
      !(await isPathAllowedIncludingRegisteredWorktrees(realTarget, store, {
        canonicalSourcePath: resolvedTarget,
        allowedRoots
      }))
    ) {
      throw new Error(PATH_ACCESS_DENIED_MESSAGE)
    }
    return realTarget
  } catch (error) {
    if (!isENOENT(error)) {
      throw error
    }
    return resolveAuthorizedMissingPath(resolvedTarget, store, allowedRoots)
  }
}

async function resolveAuthorizedMissingPath(
  resolvedTarget: string,
  store: RuntimeStore,
  allowedRoots: AllowedRootsSnapshot
): Promise<string> {
  let existingAncestor = resolvedTarget
  const missingSegments: string[] = []

  while (true) {
    try {
      const realAncestor = await realpathAcrossWslDriveMount(existingAncestor)
      const candidateTarget = resolve(realAncestor, ...missingSegments)
      if (
        !(await isPathAllowedIncludingRegisteredWorktrees(candidateTarget, store, {
          canonicalSourcePath: resolvedTarget,
          allowedRoots
        }))
      ) {
        throw new Error(PATH_ACCESS_DENIED_MESSAGE)
      }
      return candidateTarget
    } catch (error) {
      if (!isENOENT(error)) {
        throw error
      }
      if (await isSymlink(existingAncestor)) {
        // Writes create dangling-link targets that realpath cannot authorize.
        throw new Error(PATH_ACCESS_DENIED_MESSAGE)
      }
      const parent = dirname(existingAncestor)
      if (parent === existingAncestor) {
        throw error
      }
      // Canonicalize the nearest existing ancestor to catch symlink escapes through missing parents.
      missingSegments.unshift(basename(existingAncestor))
      existingAncestor = parent
    }
  }
}

async function isSymlink(path: string): Promise<boolean> {
  try {
    // A UNC drive-mount path opens only through its drive path; lstat there still sees links.
    return (await lstatWithoutArchiveLock(windowsFsPath(path))).isSymbolicLink()
  } catch (error) {
    if (isENOENT(error)) {
      return false
    }
    throw error
  }
}

async function isPathAllowedIncludingRegisteredWorktrees(
  targetPath: string,
  store: RuntimeStore,
  options: { canonicalSourcePath?: string; allowedRoots?: AllowedRootsSnapshot } = {}
): Promise<boolean> {
  if (await isPathAllowed(targetPath, store, options.allowedRoots)) {
    return true
  }

  if (await isRegisteredWorktreePath(targetPath, store)) {
    return true
  }

  if (
    await isPathAllowedByCanonicalAllowedRoot(
      targetPath,
      options.canonicalSourcePath,
      store,
      options.allowedRoots
    )
  ) {
    return true
  }

  if (
    await isPathAllowedByCanonicalRegisteredRoot(targetPath, options.canonicalSourcePath, store)
  ) {
    return true
  }

  if (options.allowedRoots?.refresh?.listings === 2) {
    return false
  }
  await ensureAuthorizedRootsCache(store, options.allowedRoots?.refresh)

  // Reuse git-trusted registered roots without spawning git worktree list on each read.
  return (
    (await isRegisteredWorktreePath(targetPath, store)) ||
    (await isPathAllowedByCanonicalRegisteredRoot(targetPath, options.canonicalSourcePath, store))
  )
}

async function isPathAllowedByCanonicalAllowedRoot(
  targetPath: string,
  sourcePath: string | undefined,
  store: RuntimeStore,
  allowedRoots?: AllowedRootsSnapshot
): Promise<boolean> {
  if (!sourcePath) {
    return false
  }
  for (const root of await (allowedRoots?.getCanonicalizable() ?? getAllowedRoots(store))) {
    const resolvedRoot = resolve(root)
    if (!(await isDescendantOrEqualAsync(sourcePath, resolvedRoot))) {
      continue
    }
    // Resolve macOS /var symlinks only for the matching root, not every repo.
    const canonicalRoot = await normalizeExistingPath(resolvedRoot)
    if (await isDescendantOrEqualAsync(targetPath, canonicalRoot)) {
      return true
    }
  }
  return false
}
