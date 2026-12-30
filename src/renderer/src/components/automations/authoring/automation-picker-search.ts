import { defaultFilter } from 'cmdk'
import { resolveWorktreeBranchLabel } from '@/lib/workspace/display/worktree-default-display-name'
import {
  composeQuickOpenText,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'

type WorkspaceOption = { displayName: string; branch?: string; project?: string }

/** Names two or more workspaces share; only those need their branch to be told apart. */
export function sharedWorkspaceNames(worktrees: readonly WorkspaceOption[]): ReadonlySet<string> {
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const { displayName } of worktrees) {
    if (seen.has(displayName)) {
      shared.add(displayName)
    }
    seen.add(displayName)
  }
  return shared
}

/** The branch a row shows beside its name, or '' when it shows none. */
export function shownWorkspaceBranch(
  { displayName, branch }: WorkspaceOption,
  sharedNames: ReadonlySet<string>
): string {
  return sharedNames.has(displayName) ? resolveWorktreeBranchLabel({ branch: branch ?? '' }) : ''
}

function scoreWorkspaceName(name: string, rawQuery: string, composedQuery: string | null): number {
  const score = defaultFilter(name, rawQuery, [])
  return score > 0 || composedQuery === null
    ? score
    : defaultFilter(composeQuickOpenText(name.toLowerCase()), composedQuery, [])
}

/**
 * cmdk's own ranking, retried on NFC-composed text so a workspace macOS stored decomposed (NFD) still matches.
 * A shown branch orders rows whose names match equally; rows that match only with it follow every name match.
 */
export function filterWorkspaceComboboxOptions<T extends WorkspaceOption>(
  worktrees: readonly T[],
  rawQuery: string,
  sharedNames: ReadonlySet<string> = sharedWorkspaceNames(worktrees)
): readonly T[] {
  if (!rawQuery) {
    return worktrees
  }
  const composedQuery = toComposedSearchQuery(rawQuery).composed
  return worktrees
    .map((worktree) => {
      const name = worktree.displayName.trim()
      const nameScore = scoreWorkspaceName(name, rawQuery, composedQuery)
      const branch = shownWorkspaceBranch(worktree, sharedNames)
      const shown = [branch, worktree.project].filter(Boolean).join(' ')
      const fullScore = shown
        ? scoreWorkspaceName(`${name} · ${shown}`, rawQuery, composedQuery)
        : 0
      // cmdk matches scattered letters, so a branch like `hotfix` also weakly matches the name `Checkout fixes`.
      return { worktree, nameScore, branchScore: fullScore > nameScore ? fullScore : 0 }
    })
    .filter((scored) => scored.nameScore > 0 || scored.branchScore > 0)
    .sort((a, b) => b.nameScore - a.nameScore || b.branchScore - a.branchScore)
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
