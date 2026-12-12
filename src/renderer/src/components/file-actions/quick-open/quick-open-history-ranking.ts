import {
  getPreparedQuickOpenFiles,
  rankQuickOpenFiles,
  QUICK_OPEN_RESULT_LIMIT
} from '../../../../../shared/quick-open/quick-open-path-search'

// One listing serves every keystroke; rebuilding its membership set per query scanned it all again.
const availablePaths = new WeakMap<readonly string[], ReadonlySet<string>>()

function getAvailableQuickOpenPaths(files: readonly string[]): ReadonlySet<string> {
  let available = availablePaths.get(files)
  if (!available) {
    available = new Set(files)
    availablePaths.set(files, available)
  }
  return available
}

export function hasAvailableQuickOpenFile(files: readonly string[], candidate: string): boolean {
  return candidate.length > 0 && getAvailableQuickOpenPaths(files).has(candidate)
}

export function rankQuickOpenFilesWithHistory(
  query: string,
  files: readonly string[],
  history: readonly string[]
): { path: string; score: number }[] {
  const available = getAvailableQuickOpenPaths(files)
  const eligibleHistory = history.filter((path) => available.has(path))
  const recent = rankQuickOpenFiles(
    query,
    getPreparedQuickOpenFiles(eligibleHistory),
    eligibleHistory.length
  )
  const recency = new Map(eligibleHistory.map((path, index) => [path, index]))
  recent.sort((a, b) => (recency.get(a.path) ?? 0) - (recency.get(b.path) ?? 0))
  const recentPaths = new Set(recent.map((item) => item.path))
  return [
    ...recent,
    ...rankQuickOpenFiles(query, getPreparedQuickOpenFiles(files)).filter(
      (item) => !recentPaths.has(item.path)
    )
  ].slice(0, QUICK_OPEN_RESULT_LIMIT)
}
