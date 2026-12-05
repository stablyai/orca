import { composeWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RepoWorktreeRowsScan } from './repo-worktree-row-resolution'

type ScanRowIndex = {
  /** Scan positions by composed worktree id. */
  byId: Map<string, number[]>
  /** Composed worktree ids by identity key, in scan order. */
  byIdentity: Map<string, string[]>
  /** Scan positions by normalized comparison path, built lazily on first path lookup. */
  byPath: Map<string, number[]> | null
}

// Observed scans are never mutated, so each is keyed once and later lookups read only their own rows.
const scanRowIndexes = new WeakMap<readonly GitWorktreeInfo[], Map<string, ScanRowIndex>>()

export function scanRowIndex(repo: Repo, worktrees: readonly GitWorktreeInfo[]): ScanRowIndex {
  let byRepo = scanRowIndexes.get(worktrees)
  if (!byRepo) {
    byRepo = new Map()
    scanRowIndexes.set(worktrees, byRepo)
  }
  let index = byRepo.get(repo.id)
  if (!index) {
    index = { byId: new Map(), byIdentity: new Map(), byPath: null }
    for (const [position, git] of worktrees.entries()) {
      const id = composeWorktreeId(repo.id, git.path)
      const positions = index.byId.get(id)
      if (positions) {
        positions.push(position)
        continue
      }
      index.byId.set(id, [position])
      const key = worktreeIdentityKey(id)
      const spellings = index.byIdentity.get(key)
      if (spellings) {
        spellings.push(id)
      } else {
        index.byIdentity.set(key, [id])
      }
    }
    byRepo.set(repo.id, index)
  }
  return index
}

function scanPathIndex(repo: Repo, worktrees: readonly GitWorktreeInfo[]): Map<string, number[]> {
  const index = scanRowIndex(repo, worktrees)
  if (!index.byPath) {
    const byPath = new Map<string, number[]>()
    for (const [position, git] of worktrees.entries()) {
      const key = normalizeRuntimePathForComparison(git.path)
      const positions = byPath.get(key)
      if (positions) {
        positions.push(position)
      } else {
        byPath.set(key, [position])
      }
    }
    index.byPath = byPath
  }
  return index.byPath
}

/** Matching checkouts for one normalized worktree identity key, in scan order. */
export function scanRowsForIdentity(
  repo: Repo,
  worktrees: readonly GitWorktreeInfo[],
  identityKey: string
): GitWorktreeInfo[] {
  const { byId, byIdentity } = scanRowIndex(repo, worktrees)
  const ids = byIdentity.get(identityKey)
  if (!ids) {
    return []
  }
  const positions = ids.flatMap((id) => byId.get(id) ?? []).sort((a, b) => a - b)
  return positions.map((position) => worktrees[position])
}

/** Matching checkouts for one normalized comparison path, in scan order. */
export function scanRowsForPath(
  repo: Repo,
  worktrees: readonly GitWorktreeInfo[],
  pathKey: string
): GitWorktreeInfo[] {
  const positions = scanPathIndex(repo, worktrees).get(pathKey)
  return positions ? positions.map((position) => worktrees[position]) : []
}

/** The scan limited to the Git checkouts with these ids, in scan order; a folder repo has no scan to narrow. */
export function scanRowsWithIds(
  repo: Repo,
  scan: RepoWorktreeRowsScan | null,
  ids: ReadonlySet<string>
): RepoWorktreeRowsScan | null {
  if (!scan) {
    return null
  }
  const { byId } = scanRowIndex(repo, scan.worktrees)
  const positions = [...ids].flatMap((id) => byId.get(id) ?? []).sort((a, b) => a - b)
  return { ...scan, worktrees: positions.map((position) => scan.worktrees[position]) }
}
