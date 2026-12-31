import { defaultFilter } from 'cmdk'
import { resolveWorktreeBranchLabel } from '@/lib/workspace/display/worktree-default-display-name'
import {
  composeQuickOpenText,
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'

type WorkspaceOption = { displayName: string; branch?: string; project?: string }

export function foldPickerSearchText(value: string): string {
  return foldLatinAccents(value.toLowerCase())
}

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

type PickerScore = { folded: number; spelled: number }

const NO_MATCH: PickerScore = { folded: 0, spelled: 0 }

function createPickerScorer(query: string): (text: string) => PickerScore {
  const composedQuery = toComposedSearchQuery(query).composed
  const foldedQuery = foldLatinAccents(query)
  const foldedComposedQuery = toComposedSearchQuery(foldedQuery).composed
  return (text) => {
    const spelled = scoreWorkspaceName(text, query, composedQuery)
    const foldedText = foldLatinAccents(text)
    const folded =
      foldedText === text && foldedQuery === query
        ? spelled
        : scoreWorkspaceName(foldedText, foldedQuery, foldedComposedQuery)
    return { folded, spelled }
  }
}

const comparePickerScores = (a: PickerScore, b: PickerScore): number =>
  b.folded - a.folded || b.spelled - a.spelled

/**
 * cmdk's own ranking without accents; the typed spelling wins ties. Retried on NFC-composed text for NFD names.
 * A shown branch orders rows whose names match equally; rows that match only with it follow every name match.
 */
export function filterWorkspaceComboboxOptions<T extends WorkspaceOption>(
  worktrees: readonly T[],
  rawQuery: string,
  sharedNames: ReadonlySet<string> = sharedWorkspaceNames(worktrees)
): readonly T[] {
  const query = rawQuery.trim()
  if (!query) {
    return worktrees
  }
  const scoreText = createPickerScorer(query)
  return worktrees
    .map((worktree) => {
      const name = worktree.displayName.trim()
      const nameScore = scoreText(name)
      const branch = shownWorkspaceBranch(worktree, sharedNames)
      const shown = [branch, worktree.project].filter(Boolean).join(' ')
      const fullScore = shown ? scoreText(`${name} · ${shown}`) : NO_MATCH
      // cmdk matches scattered letters, so a branch like `hotfix` also weakly matches the name `Checkout fixes`.
      const branchScore = fullScore.folded > nameScore.folded ? fullScore : NO_MATCH
      return { worktree, nameScore, branchScore }
    })
    .filter((scored) => scored.nameScore.folded > 0 || scored.branchScore.folded > 0)
    .sort(
      (a, b) =>
        comparePickerScores(a.nameScore, b.nameScore) ||
        comparePickerScores(a.branchScore, b.branchScore)
    )
    .map((scored) => scored.worktree)
}

/** Items matching as typed, then those matching only without accents; each group keeps its order. */
export function typedSpellingFirst<T>(
  items: readonly T[],
  matchesTyped: (item: T) => boolean,
  matchesFolded: (item: T) => boolean
): readonly T[] {
  const typed: T[] = []
  const foldedOnly: T[] = []
  for (const item of items) {
    if (matchesTyped(item)) {
      typed.push(item)
    } else if (matchesFolded(item)) {
      foldedOnly.push(item)
    }
  }
  return [...typed, ...foldedOnly]
}

/** Bots sit beside projects in the same picker, so their names match a composed query the same way. */
export function filterAutomationProjectBots<T extends { name: string }>(
  bots: readonly T[],
  rawQuery: string
): readonly T[] {
  const trimmed = rawQuery.trim()
  const query = toComposedSearchQuery(trimmed)
  const foldedQuery = toComposedSearchQuery(foldPickerSearchText(trimmed))
  return query.lower
    ? typedSpellingFirst(
        bots,
        (bot) => includesComposedSearchText(bot.name.toLowerCase(), query),
        (bot) => includesComposedSearchText(foldPickerSearchText(bot.name), foldedQuery)
      )
    : bots
}
