import { defaultFilter } from 'cmdk'
import {
  includesComposedSearchText,
  lowerQuickOpenText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

// Fold final sigma without composing, so a decomposed name still matches an ASCII prefix.
const foldFinalSigma = (text: string): string => text.replaceAll('ς', 'σ')

function scoreWorkspaceName(name: string, rawQuery: string, composedQuery: string | null): number {
  const score = defaultFilter(name, rawQuery, [])
  return score > 0 || composedQuery === null
    ? score
    : defaultFilter(lowerQuickOpenText(name), composedQuery, [])
}

/** cmdk's own ranking, retried on NFC-composed text so a workspace macOS stored decomposed (NFD) still matches. */
export function filterWorkspaceComboboxOptions<T extends { displayName: string }>(
  worktrees: readonly T[],
  rawQuery: string
): readonly T[] {
  if (!rawQuery) {
    return worktrees
  }
  const composedQuery = toComposedSearchQuery(lowerQuickOpenText(rawQuery)).composed
  return worktrees
    .map((worktree) => ({
      worktree,
      score: scoreWorkspaceName(worktree.displayName.trim(), rawQuery, composedQuery)
    }))
    .filter((scored) => scored.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((scored) => scored.worktree)
}

/** Bots sit beside projects in the same picker, so their names match a composed query the same way. */
export function filterAutomationProjectBots<T extends { name: string }>(
  bots: readonly T[],
  rawQuery: string
): readonly T[] {
  const query = toComposedSearchQuery(foldFinalSigma(rawQuery.trim().toLowerCase()))
  return query.lower
    ? bots.filter((bot) =>
        includesComposedSearchText(foldFinalSigma(bot.name.toLowerCase()), query)
      )
    : bots
}
