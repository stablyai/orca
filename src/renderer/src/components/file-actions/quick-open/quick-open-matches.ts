import {
  lowerQuickOpenText,
  QUICK_OPEN_RESULT_LIMIT
} from '#shared/quick-open/quick-open-path-search'
import {
  findQuickOpenDiffTarget,
  preferListedQuickOpenTarget,
  type QuickOpenQueryTarget
} from '#shared/quick-open/quick-open-query-target'
import { rankQuickOpenFilesWithHistory } from './quick-open-history-ranking'

export type QuickOpenMatch = { path: string; target: QuickOpenQueryTarget }

/** Files for a typed or pasted query, each with the location to open it at. */
export function findQuickOpenMatches(
  query: string,
  parsed: QuickOpenQueryTarget,
  files: readonly string[],
  history: readonly string[],
  hostFoldsUnicodeSpellings: () => boolean,
  hostMatches?: readonly string[]
): QuickOpenMatch[] {
  const target = preferListedQuickOpenTarget(query, parsed, files, hostMatches)
  const matches = rankQuickOpenFilesWithHistory(
    target.pathQuery,
    files,
    history,
    hostFoldsUnicodeSpellings,
    hostMatches
  ).map(({ path }) => ({ path, target }))
  const diffTarget =
    target === parsed ? findQuickOpenDiffTarget(query, parsed, files, hostMatches) : null
  if (!diffTarget) {
    return matches
  }
  const diffRow = { path: diffTarget.pathQuery, target: diffTarget }
  const others = matches.filter(({ path }) => path !== diffRow.path)
  const best = matches[0]
  const ordered =
    best && best.path !== diffRow.path && outranksDiffPath(best.path, parsed.pathQuery, history)
      ? [best, diffRow, ...others.slice(1)]
      : [diffRow, ...others]
  return ordered.slice(0, QUICK_OPEN_RESULT_LIMIT)
}

/** Holds the whole typed path, and is a recent file or sits in a real folder named like the typed `a/` or `b/`. */
function outranksDiffPath(path: string, pathQuery: string, history: readonly string[]): boolean {
  const typed = lowerQuickOpenText(pathQuery)
  const lower = lowerQuickOpenText(path)
  return lower.includes(typed) && (history.includes(path) || `/${lower}`.includes(`/${typed}`))
}
