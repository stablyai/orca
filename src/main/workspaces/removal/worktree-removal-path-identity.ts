import { lstat, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath
} from '../../git/worktrees/catalog/worktree-path-comparison'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { mapWithConcurrencyUntilFailure } from '../../../shared/concurrency/map-with-concurrency'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { getPathOps } from './worktree-removal-home-guard'

/** Matches the background removal fs concurrency, so identity checks never hold more than two native calls. */
const IDENTITY_FS_CONCURRENCY = 2

type ResolvedPath =
  | { kind: 'resolved'; path: string; exists: boolean }
  /** Something exists at a step that realpath cannot follow: a dangling link, junction or mount. */
  | { kind: 'unresolved_alias' }

class PossiblySameLocation extends Error {}

/**
 * 'absent' only when no listed worktree, and not the main checkout, can be the vacated path under
 * another spelling. Errors reject; the caller settles them as unknown.
 */
export async function checkoutIdentityVerdict(
  record: { repoPath: string; worktreePath: string },
  worktrees: readonly GitWorktreeInfo[],
  signal: AbortSignal
): Promise<'absent' | 'unknown'> {
  const main = worktrees[0]
  // A non-bare main row that is not the repo and has no real `.git` entry is an admin dir, not a certifiable toplevel.
  if (main && !main.isBare && !areWorktreePathsEqual(main.path, record.repoPath)) {
    signal.throwIfAborted()
    const gitEntry = await lstat(getPathOps(main.path).join(main.path, '.git')).catch(() => null)
    if (!gitEntry || gitEntry.isSymbolicLink()) {
      return 'unknown'
    }
  }
  const vacated = await resolveForIdentity(record.worktreePath, signal)
  if (vacated.kind === 'unresolved_alias') {
    return 'unknown'
  }
  signal.throwIfAborted()
  const vacatedStats = vacated.exists ? await lstat(vacated.path, { bigint: true }) : undefined
  // A resolved path that lstat now sees as a link was swapped after realpath; its inode proves nothing.
  if (vacatedStats?.isSymbolicLink()) {
    return 'unknown'
  }
  // The repo path is a witness: a main checkout moved or linked onto the vacated path counts too.
  const candidates = [...worktrees.map((worktree) => worktree.path), record.repoPath]
  try {
    await mapWithConcurrencyUntilFailure(candidates, IDENTITY_FS_CONCURRENCY, async (path) => {
      signal.throwIfAborted()
      const listed = await resolveForIdentity(path, signal)
      if (
        listed.kind === 'unresolved_alias' ||
        (await mayBeSameLocation(vacated, vacatedStats, listed, signal))
      ) {
        throw new PossiblySameLocation()
      }
    })
  } catch (error) {
    if (error instanceof PossiblySameLocation) {
      return 'unknown'
    }
    throw error
  }
  if (!vacated.exists) {
    // Re-observe once: a checkout recreated during the loop invalidates the missing-path cases.
    const again = await resolveForIdentity(record.worktreePath, signal)
    if (again.kind === 'unresolved_alias' || again.exists) {
      return 'unknown'
    }
  }
  return 'absent'
}

async function mayBeSameLocation(
  vacated: { path: string; exists: boolean },
  vacatedStats: BigIntStats | undefined,
  listed: { path: string; exists: boolean },
  signal: AbortSignal
): Promise<boolean> {
  if (areWorktreePathsEqual(vacated.path, listed.path)) {
    return true
  }
  if (vacatedStats && listed.exists) {
    signal.throwIfAborted()
    const listedStats = await lstat(listed.path, { bigint: true })
    // Only two real, differing inode identities prove distinct locations; a link swapped in after realpath does not.
    return (
      listedStats.isSymbolicLink() ||
      vacatedStats.ino === 0n ||
      listedStats.ino === 0n ||
      (vacatedStats.dev === listedStats.dev && vacatedStats.ino === listedStats.ino)
    )
  }
  const sameFoldedSpelling = identityFoldKey(vacated.path) === identityFoldKey(listed.path)
  if (vacated.exists !== listed.exists) {
    // Realpath follows every existing ancestor, so only a folding collision is a contradiction (a race).
    return sameFoldedSpelling
  }
  // Both missing: nothing on disk can prove identity, so any spelling folding might merge fails closed.
  return (
    sameFoldedSpelling || hasUnprovableSpelling(vacated.path) || hasUnprovableSpelling(listed.path)
  )
}

function identityFoldKey(path: string): string {
  return canonicalWorktreePath(stripWin32LongPathPrefix(path)).normalize('NFC').toLowerCase()
}

function hasUnprovableSpelling(path: string): boolean {
  for (let index = 0; index < path.length; index += 1) {
    if (path.charCodeAt(index) > 0x7f) {
      return true
    }
  }
  // An 8.3 short name (PROGRA~1) can't be proved distinct from its long name while missing.
  return getPathOps(path).sep === '\\' && /~[0-9]/.test(path)
}

/** Realpath of the nearest existing ancestor plus the missing tail, keeping the input namespace for I/O. */
export async function resolveForIdentity(path: string, signal: AbortSignal): Promise<ResolvedPath> {
  const pathOps = getPathOps(path)
  const root = walkRoot(path)
  if (root === '') {
    throw new Error(`Path is not absolute: ${path}`)
  }
  const missing: string[] = []
  let ancestor = trimTrailingSeparators(path, root)
  for (;;) {
    signal.throwIfAborted()
    try {
      const real = await realpath(ancestor)
      return {
        kind: 'resolved',
        path: missing.length === 0 ? real : pathOps.join(real, ...missing),
        exists: missing.length === 0
      }
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error
      }
    }
    signal.throwIfAborted()
    try {
      await lstat(ancestor)
      return { kind: 'unresolved_alias' }
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error
      }
    }
    const step = parentStep(ancestor, root)
    if (!step) {
      throw new Error(`Path root could not be resolved: ${root}`)
    }
    missing.unshift(step.name)
    ancestor = step.parent
  }
}

function isMissingPathError(error: unknown): boolean {
  const code = getErrorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** The root a parent walk must never climb above, including namespaced and UNC share roots. */
export function walkRoot(path: string): string {
  const namespacedUnc = /^\\\\\?\\UNC\\[^\\]+\\[^\\]+(?:\\|$)/i.exec(path)
  if (namespacedUnc) {
    return withTrailingBackslash(namespacedUnc[0])
  }
  const namespacedDrive = /^\\\\\?\\[A-Za-z]:(?:\\|$)/.exec(path)
  if (namespacedDrive) {
    return withTrailingBackslash(namespacedDrive[0])
  }
  const unc = /^[\\/]{2}[^\\/?]+[\\/][^\\/]+(?:[\\/]|$)/.exec(path)
  if (unc) {
    return unc[0]
  }
  return getPathOps(path).parse(path).root
}

function withTrailingBackslash(value: string): string {
  return value.endsWith('\\') ? value : `${value}\\`
}

function isSeparator(char: string, path: string): boolean {
  return char === '/' || (char === '\\' && getPathOps(path).sep === '\\')
}

function trimTrailingSeparators(path: string, root: string): string {
  let end = path.length
  while (end > root.length && isSeparator(path[end - 1], path)) {
    end -= 1
  }
  return path.slice(0, end)
}

/** Remove one segment by string, never above the root; `.`/`..` segments are not walked. */
function parentStep(path: string, root: string): { parent: string; name: string } | null {
  if (path.length <= root.length) {
    return null
  }
  let index = path.length - 1
  while (index >= root.length && !isSeparator(path[index], path)) {
    index -= 1
  }
  const name = path.slice(index + 1)
  if (name === '' || name === '.' || name === '..') {
    return null
  }
  return { parent: trimTrailingSeparators(path.slice(0, Math.max(index, root.length)), root), name }
}
