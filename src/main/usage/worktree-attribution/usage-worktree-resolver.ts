import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { canonicalizeUsageWorktreePaths } from './usage-worktree-canonicalizer'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'

/** Maps an event's `cwd` to the worktree that contains it, or null when it is outside every one. */
export type UsageWorktreeResolver = (cwd: string) => UsageScanWorktreeRef | null

// Git composes macOS paths while a folder on disk or a logged cwd can be decomposed.
function comparableFsPath(pathValue: string): string {
  const normalized = canonicalWorktreePath(pathValue)
  return process.platform === 'darwin' ? normalized.normalize('NFC') : normalized
}

async function canonicalizePath(pathValue: string): Promise<string> {
  try {
    return comparableFsPath(await realpath(pathValue))
  } catch {
    return comparableFsPath(pathValue)
  }
}

function findContainingWorktree(
  cwd: string,
  worktreeByPath: ReadonlyMap<string, UsageScanWorktreeRef>
): UsageScanWorktreeRef | null {
  let candidate = comparableFsPath(cwd)
  // Canonical WSL keys use / and retain Linux case. win32.relative folds the entire path.
  const dirname = candidate.startsWith('/') ? posix.dirname : win32.dirname
  while (true) {
    const match = worktreeByPath.get(candidate)
    if (match) {
      return match
    }
    const parent = dirname(candidate)
    // Never cross from a WSL share into the POSIX root.
    if (parent === candidate || parent === '//') {
      return null
    }
    candidate = parent
  }
}

/** Memoize per cwd within one scan to avoid events × worktrees attribution cost (STA-7724). */
export async function createUsageWorktreeResolver(
  worktrees: readonly UsageScanWorktreeRef[]
): Promise<UsageWorktreeResolver> {
  const canonicalized = await canonicalizeUsageWorktreePaths(worktrees, canonicalizePath)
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
    const resolved = findContainingWorktree(cwd, worktreeByPath)
    worktreeByCwd.set(cwd, resolved)
    return resolved
  }
}
