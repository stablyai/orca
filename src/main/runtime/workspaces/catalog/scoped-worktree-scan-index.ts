import { composeWorktreeId, worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RepoWorktreeRowsScan } from './repo-worktree-row-resolution'

type ScanRowIndex = {
  /** Scan positions by composed worktree id. */
  byId: Map<string, number[]>
  /** Composed worktree ids by identity key, in scan order. */
  byIdentity: Map<string, string[]>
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
    index = { byId: new Map(), byIdentity: new Map() }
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
