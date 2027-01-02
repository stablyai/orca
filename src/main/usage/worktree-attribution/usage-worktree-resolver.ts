import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { canonicalizeUsageWorktreePaths } from './usage-worktree-canonicalizer'
import { looksLikeWindowsPath, normalizeFsPath } from './usage-path-comparison'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

type CanonicalizedUsageWorktreeRef = UsageScanWorktreeRef & { canonicalPath: string }

/** Maps an event's `cwd` to the worktree that contains it, or null when it is outside every one. */
export type UsageWorktreeResolver = (cwd: string) => UsageScanWorktreeRef | null

function isContainingPath(candidatePath: string, targetPath: string): boolean {
  const useWin32 = looksLikeWindowsPath(candidatePath) || looksLikeWindowsPath(targetPath)
  const relativePath = useWin32
    ? win32.relative(candidatePath, targetPath)
    : posix.relative(candidatePath, targetPath)
  if (!relativePath) {
    return true
  }
  // Windows cross-drive relative paths are absolute; reject them to avoid attributing usage to the wrong worktree.
  const isAbsoluteRelative = useWin32
    ? win32.isAbsolute(relativePath)
    : posix.isAbsolute(relativePath)
  const parentPrefix = useWin32 ? `..${win32.sep}` : `..${posix.sep}`
  // Only .. and ../ escape; ..name remains a valid child.
  return (
    !isAbsoluteRelative &&
    relativePath !== '..' &&
    !relativePath.startsWith(parentPrefix) &&
    relativePath !== '.'
  )
}

// Git composes macOS paths while a folder on disk or a logged cwd can be decomposed.
function comparableFsPath(pathValue: string): string {
  const normalized = normalizeFsPath(pathValue)
  return process.platform === 'darwin' ? normalized.normalize('NFC') : normalized
}

async function canonicalizePath(pathValue: string): Promise<string | null> {
  try {
    return comparableFsPath(await realpath(pathValue))
  } catch {
    return null
  }
}

function findContainingWorktree(
  cwd: string,
  worktrees: readonly CanonicalizedUsageWorktreeRef[]
): UsageScanWorktreeRef | null {
  const normalizedCwd = comparableFsPath(cwd)
  for (const worktree of worktrees) {
    if (areWorktreePathsEqual(worktree.canonicalPath, normalizedCwd)) {
      return worktree
    }
    if (isContainingPath(worktree.canonicalPath, normalizedCwd)) {
      return worktree
    }
  }
  return null
}

export function resolveUsageWorktreePaths(worktrees: readonly UsageScanWorktreeRef[]) {
  return canonicalizeUsageWorktreePaths(worktrees, canonicalizePath)
}

/** Memoize per cwd within one scan to avoid events × worktrees attribution cost (STA-7724). */
export async function createUsageWorktreeResolver(
  worktrees: readonly UsageScanWorktreeRef[]
): Promise<UsageWorktreeResolver> {
  const canonicalized = (await resolveUsageWorktreePaths(worktrees)).map((row) => ({
    ...row,
    canonicalPath: comparableFsPath(row.canonicalPath ?? row.path)
  }))
  canonicalized.sort((left, right) => right.canonicalPath.length - left.canonicalPath.length)
  // Providers can report the registered path as typed, including a symlinked workspace root.
  const aliases = canonicalized.flatMap((worktree) => {
    const registered = comparableFsPath(worktree.path)
    if (registered === worktree.canonicalPath) {
      return []
    }
    const paths = looksLikeWindowsPath(registered) ? win32 : posix
    return canonicalized
      .filter((child) => isContainingPath(worktree.canonicalPath, child.canonicalPath))
      .map((child) => ({
        ...child,
        canonicalPath: comparableFsPath(
          paths.join(registered, paths.relative(worktree.canonicalPath, child.canonicalPath))
        )
      }))
  })
  if (aliases.length) {
    canonicalized.push(...aliases)
    canonicalized.sort((a, b) => b.canonicalPath.length - a.canonicalPath.length)
  }
  // Most sessions run at a worktree root; skip the linear containment scan for those.
  const worktreeByPath = new Map<string, UsageScanWorktreeRef>()
  for (const worktree of canonicalized) {
    if (!worktreeByPath.has(worktree.canonicalPath)) {
      worktreeByPath.set(worktree.canonicalPath, worktree)
    }
  }
  const worktreeByCwd = new Map<string, UsageScanWorktreeRef | null>()
  return (cwd) => {
    const memoized = worktreeByCwd.get(cwd)
    // Outside-worktree null results are cached too; only undefined misses.
    if (memoized !== undefined) {
      return memoized
    }
    const resolved =
      worktreeByPath.get(comparableFsPath(cwd)) ?? findContainingWorktree(cwd, canonicalized)
    worktreeByCwd.set(cwd, resolved)
    return resolved
  }
}
