import type {
  NestedRepoCandidate,
  NestedRepoScanResult
} from '../../../../../../shared/project/groups/project-group-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import { getRelativePathInsideRoot } from '@/lib/path'
import { uiCollator } from '@/i18n/ui-intl-formatters'

export type NestedRepository = NestedRepoCandidate & {
  /** POSIX-style path relative to the scanned worktree root. */
  relativePath: string
}

export type NestedRepositoryScanState = {
  status: 'idle' | 'scanning' | 'ready' | 'error'
  scan: NestedRepoScanResult | null
  repositories: NestedRepository[]
  error: string | null
}

export type NestedRepositoryGroup = {
  repository: NestedRepository
  entries: GitStatusEntry[]
  /** Staged rows in the unfiltered status; committing is irrelevant to the file filter. */
  stagedCount: number
  /** Unstaged and untracked rows in the unfiltered status, for Stage all. */
  pendingCount: number
  /** Distinct paths Discard all would touch, from the unfiltered status. */
  discardableCount: number
  branch: string | null
  error: string | null
  didHitLimit: boolean
}

export function shortBranchName(branch: string | undefined): string | null {
  if (!branch) {
    return null
  }
  return branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch
}

// Bounded so an idle panel switch cannot walk an enormous checkout; progress arrives while scanning.
export const NESTED_REPOSITORY_SCAN_OPTIONS = {
  maxDepth: 6,
  maxRepos: 200,
  // Cold first walk of a large checkout (58 repos) measured ~11s, so 15s timed out on cold start.
  timeoutMs: 30_000,
  includeGitRoot: true,
  includeNestedRepos: true,
  worktreeRepositoriesOnly: true,
  ignoreGitignoreRules: true
} as const
export const SCAN_CACHE_TTL_MS = 5 * 60_000

const scanCache = new Map<string, { scan: NestedRepoScanResult; at: number }>()
// Shared option identity: the UI-locale collator cache rebuilds when the language changes.
const REPOSITORY_PATH_ORDER: Intl.CollatorOptions = { numeric: true, sensitivity: 'base' }

export function readCachedNestedRepositoryScan(rootPath: string): NestedRepoScanResult | null {
  const cached = scanCache.get(rootPath)
  return cached && Date.now() - cached.at < SCAN_CACHE_TTL_MS ? cached.scan : null
}

export function writeCachedNestedRepositoryScan(
  rootPath: string,
  scan: NestedRepoScanResult
): void {
  scanCache.set(rootPath, { scan, at: Date.now() })
}

export function repositoriesFromScan(
  rootPath: string,
  scan: NestedRepoScanResult
): NestedRepository[] {
  const repositories = new Map<string, NestedRepository>()
  for (const candidate of scan.repos) {
    const relativePath = getRelativePathInsideRoot(candidate.path, rootPath)
    if (relativePath === null || relativePath === '') {
      continue
    }
    repositories.set(candidate.path, { ...candidate, relativePath })
  }
  const byPath = uiCollator(REPOSITORY_PATH_ORDER)
  return [...repositories.values()].sort(
    (left, right) =>
      byPath.compare(left.relativePath, right.relativePath) ||
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
  )
}

/** Drop statuses for repositories no longer present; return the original object when nothing was dropped. */
export function keepKnownStatuses(
  previous: Record<string, NestedRepositoryStatusEntry>,
  repositories: readonly NestedRepository[]
): Record<string, NestedRepositoryStatusEntry> {
  const next: Record<string, NestedRepositoryStatusEntry> = {}
  let kept = 0
  for (const repository of repositories) {
    const entry = previous[repository.path]
    if (entry) {
      next[repository.path] = entry
      kept += 1
    }
  }
  // Repository paths are unique, so an equal count means the same key set survived.
  return kept === Object.keys(previous).length ? previous : next
}

export function nestedRepositoryErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
