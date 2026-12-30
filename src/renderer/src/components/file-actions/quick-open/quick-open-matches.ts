import { QUICK_OPEN_RESULT_LIMIT } from '#shared/quick-open/quick-open-path-search'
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
  const diffPath = diffTarget.pathQuery
  return [
    { path: diffPath, target: diffTarget },
    ...matches.filter(({ path }) => path !== diffPath)
  ].slice(0, QUICK_OPEN_RESULT_LIMIT)
}
