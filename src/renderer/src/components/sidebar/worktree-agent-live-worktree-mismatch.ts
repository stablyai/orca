import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import {
  isPathInsideOrEqual,
  isPosixAbsolutePath,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { parseWslUncPath, windowsDrivePathToLinux } from '#shared/file-access/wsl-paths'
import type { Worktree } from '#shared/worktree/types'
import { isAgentScratchWorktreePath } from '#shared/worktree/visibility/agent-scratch-worktrees'

type KnownWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'path' | 'hostId' | 'runtimeOwnerEnvironmentId'
>

/** The path as an agent started at `cwd` spells it; one inside WSL reports Linux paths. */
function asAgentSpells(path: string, cwd: string): string {
  return isPosixAbsolutePath(cwd)
    ? (parseWslUncPath(path)?.linuxPath ?? windowsDrivePathToLinux(path) ?? path)
    : path
}

/** The other worktree of the same repo and host that an agent started in, or null. */
export function findAgentLiveWorktree<T extends KnownWorktree>(
  cwd: string,
  own: KnownWorktree,
  worktrees: readonly T[]
): T | null {
  if (!isRuntimePathAbsolute(cwd)) {
    return null
  }
  const host = worktreeCopyOwnerKey(own)
  let best: { worktree: T; path: string; length: number } | undefined
  for (const worktree of worktrees) {
    if (worktree.repoId !== own.repoId || worktreeCopyOwnerKey(worktree) !== host) {
      continue
    }
    const path = asAgentSpells(worktree.path, cwd)
    const length = normalizeRuntimePathForComparison(path).length
    if (isPathInsideOrEqual(path, cwd) && length > (best?.length ?? 0)) {
      best = { worktree, path, length }
    }
  }
  // An agent's new checkout sits inside its repo and may not be listed yet.
  return best && best.worktree.id !== own.id && !isAgentScratchWorktreePath(best.path, cwd, [])
    ? best.worktree
    : null
}
