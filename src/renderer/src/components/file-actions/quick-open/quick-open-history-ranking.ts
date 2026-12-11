import {
  composeQuickOpenText,
  getPreparedQuickOpenFiles,
  NON_ASCII,
  rankQuickOpenFiles,
  QUICK_OPEN_RESULT_LIMIT
} from '../../../../../shared/quick-open/quick-open-path-search'

type ListedPaths = { exact: ReadonlySet<string>; decomposed?: ReadonlyMap<string, string> }

// One listing serves every keystroke; rebuilding its lookup structures per query scanned it all again.
const listedPaths = new WeakMap<readonly string[], ListedPaths>()

function decomposedListing(files: readonly string[]): ReadonlyMap<string, string> {
  const decomposed = new Map<string, string>()
  for (const file of files) {
    const composed = composeQuickOpenText(file)
    if (composed !== file && !decomposed.has(composed)) {
      decomposed.set(composed, file)
    }
  }
  return decomposed
}

function resolveListedHistoryPaths(files: readonly string[], history: readonly string[]): string[] {
  let listed = listedPaths.get(files)
  if (!listed) {
    listed = { exact: new Set(files) }
    listedPaths.set(files, listed)
  }
  const found = new Set<string>()
  for (const path of history) {
    if (listed.exact.has(path)) {
      found.add(path)
      continue
    }
    if (!NON_ASCII.test(path)) {
      continue
    }
    const composed = composeQuickOpenText(path)
    if (composed !== path && listed.exact.has(composed)) {
      found.add(composed)
      continue
    }
    // macOS lists a decomposed (NFD) name for a file opened with its composed (NFC) spelling.
    listed.decomposed ??= decomposedListing(files)
    const match = listed.decomposed.get(composed)
    if (match !== undefined) {
      found.add(match)
    }
  }
  return [...found]
}

export function rankQuickOpenFilesWithHistory(
  query: string,
  files: readonly string[],
  history: readonly string[]
): { path: string; score: number }[] {
  const eligibleHistory = resolveListedHistoryPaths(files, history)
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
