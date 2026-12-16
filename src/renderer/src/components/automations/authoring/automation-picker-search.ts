import { defaultFilter } from 'cmdk'
import {
  type ComposedSearchQuery,
  composeSearchCandidate,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/composed-search-text'

function scoreWorkspaceName(name: string, rawQuery: string, query: ComposedSearchQuery): number {
  const score = defaultFilter(name, rawQuery, [])
  return score > 0 || query.composed === null
    ? score
    : defaultFilter(composeSearchCandidate(name.toLowerCase(), query), query.composed, [])
}

/** cmdk's own ranking, retried on NFC-composed text so a workspace macOS stored decomposed (NFD) still matches. */
export function filterWorkspaceComboboxOptions<T extends { displayName: string }>(
  worktrees: readonly T[],
  rawQuery: string
): readonly T[] {
  if (!rawQuery) {
    return worktrees
  }
  const query = toComposedSearchQuery(rawQuery)
  return worktrees
    .map((worktree) => ({
      worktree,
      score: scoreWorkspaceName(worktree.displayName.trim(), rawQuery, query)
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
  const query = toComposedSearchQuery(rawQuery.trim())
  return query.lower
    ? bots.filter((bot) => includesComposedSearchText(bot.name.toLowerCase(), query))
    : bots
}
