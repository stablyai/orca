import {
  getPreparedQuickOpenFiles,
  NON_ASCII,
  prepareQuickOpenFiles,
  quickOpenInitialsMatcher,
  quickOpenTextMatcher,
  rankQuickOpenFiles,
  QUICK_OPEN_EXACT_PATH_SCORE,
  QUICK_OPEN_RESULT_LIMIT
} from '#shared/quick-open/quick-open-path-search'

type ListedPaths = {
  exact: ReadonlySet<string>
  /** Null when the listing's host keeps both spellings apart; unset until a history entry needs it. */
  composed?: ReadonlyMap<string, string> | null
}

// One listing serves every keystroke; rebuilding its membership set per query scanned it all again.
const listedPaths = new WeakMap<readonly string[], ListedPaths>()

function composedListing(files: readonly string[]): ReadonlyMap<string, string> {
  const composed = new Map<string, string>()
  for (const file of files) {
    if (NON_ASCII.test(file)) {
      const key = file.normalize('NFC')
      if (!composed.has(key)) {
        composed.set(key, file)
      }
    }
  }
  return composed
}

/** The listed spelling of each history entry, newest first. */
function listedHistoryPaths(
  files: readonly string[],
  history: readonly string[],
  hostFoldsUnicodeSpellings: () => boolean
): string[] {
  let listed = listedPaths.get(files)
  if (!listed) {
    listed = { exact: new Set(files) }
    listedPaths.set(files, listed)
  }
  const found = new Set<string>()
  for (const path of history) {
    if (listed.exact.has(path)) {
      found.add(path)
    } else if (NON_ASCII.test(path)) {
      // A listing comes from one host, so its spelling rule is read once per listing, not per query.
      if (listed.composed === undefined) {
        listed.composed = hostFoldsUnicodeSpellings() ? composedListing(files) : null
      }
      const match = listed.composed?.get(path.normalize('NFC'))
      if (match !== undefined) {
        found.add(match)
      }
    }
  }
  return [...found]
}

export function rankQuickOpenFilesWithHistory(
  query: string,
  files: readonly string[],
  history: readonly string[],
  hostFoldsUnicodeSpellings: () => boolean,
  /** The host's best matches, for a listing that stopped at its cap. */
  hostMatches: readonly string[] = []
): { path: string; score: number }[] {
  const eligibleHistory = listedHistoryPaths(files, history, hostFoldsUnicodeSpellings)
  const recent = rankQuickOpenFiles(
    query,
    getPreparedQuickOpenFiles(eligibleHistory),
    eligibleHistory.length
  )
  const recency = new Map(eligibleHistory.map((path, index) => [path, index]))
  recent.sort((a, b) => (recency.get(a.path) ?? 0) - (recency.get(b.path) ?? 0))
  let ranked = rankQuickOpenFiles(query, getPreparedQuickOpenFiles(files))
  if (hostMatches.length > 0) {
    // Rank two short lists: a merged copy of the capped listing would be prepared again per query.
    const shortlist = new Set([...ranked.map((item) => item.path), ...hostMatches])
    ranked = rankQuickOpenFiles(query, prepareQuickOpenFiles([...shortlist]))
  }
  if (ranked.length === 0) {
    return ranked
  }
  // Scattered letters in a long recent path must not outrank a file that really has the typed name.
  const containsQuery = quickOpenTextMatcher(query)
  const isInitials = quickOpenInitialsMatcher(query)
  const leading = containsQuery(ranked[0].path, true)
    ? recent.filter((item) => containsQuery(item.path) || isInitials(item.path))
    : recent
  const first = ranked[0]
  // An explicit path names one file; a bare filename still lets recent visits win.
  const promoted =
    /[\\/]/.test(query) && first.score === QUICK_OPEN_EXACT_PATH_SCORE
      ? [first, ...leading.filter((item) => item.path !== first.path)]
      : leading
  const promotedPaths = new Set(promoted.map((item) => item.path))
  const results = [...promoted, ...ranked.filter((item) => !promotedPaths.has(item.path))]
  const wanted = query
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
  // An explicit relative path names one file. A bare filename or a folder still lets recent visits lead.
  if (leading.length && /[\\/]/.test(query) && !wanted.endsWith('/')) {
    // Listings already use `/`, so a backslash in a listed path is part of a POSIX name.
    let index = results.findIndex(({ path }) => path === wanted)
    if (index < 0 && NON_ASCII.test(wanted)) {
      const composed = wanted.normalize('NFC')
      const equivalent = results.findIndex(({ path }) => path.normalize('NFC') === composed)
      if (equivalent > 0 && hostFoldsUnicodeSpellings()) {
        index = equivalent
      }
    }
    if (index > 0) {
      results.unshift(...results.splice(index, 1))
    }
  }
  return results.slice(0, QUICK_OPEN_RESULT_LIMIT)
}
