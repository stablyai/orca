import { defaultFilter } from 'cmdk'
import { isRepoSearchQueryTooLarge, searchRepos } from '@/lib/workspace/catalog/repo-search'
import { resolveWorktreeBranchLabel } from '@/lib/workspace/display/worktree-default-display-name'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  composeQuickOpenText,
  includesComposedSearchText,
  toComposedSearchQuery,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { Repo } from '#shared/repository/repo-types'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'

type WorkspaceOption = { displayName: string; branch?: string; project?: string }

function foldPickerSearchText(value: string): string {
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

type WorkspaceSearchText<T> = { worktree: T; name: string; withBranch: string }

function rankWorkspaceSearchTexts<T>(
  texts: readonly WorkspaceSearchText<T>[],
  query: string
): WorkspaceSearchText<T>[] {
  const composedQuery = toComposedSearchQuery(query).composed
  return texts
    .map((text) => {
      const nameScore = scoreWorkspaceName(text.name, query, composedQuery)
      const fullScore = text.withBranch
        ? scoreWorkspaceName(text.withBranch, query, composedQuery)
        : 0
      // cmdk matches scattered letters, so a branch like `hotfix` also weakly matches the name `Checkout fixes`.
      return { text, nameScore, branchScore: fullScore > nameScore ? fullScore : 0 }
    })
    .filter((scored) => scored.nameScore > 0 || scored.branchScore > 0)
    .sort((a, b) => b.nameScore - a.nameScore || b.branchScore - a.branchScore)
    .map((scored) => scored.text)
}

function workspaceSearchTexts<T extends WorkspaceOption>(
  worktrees: readonly T[],
  sharedNames: ReadonlySet<string>
): WorkspaceSearchText<T>[] {
  return worktrees.map((worktree) => {
    const name = worktree.displayName.trim()
    const branch = shownWorkspaceBranch(worktree, sharedNames)
    const shown = [branch, worktree.project].filter(Boolean).join(' ')
    return { worktree, name, withBranch: shown ? `${name} · ${shown}` : '' }
  })
}

/**
 * cmdk's own ranking, retried on NFC-composed text so a workspace macOS stored decomposed (NFD) still matches.
 * A shown branch orders rows whose names match equally; rows that match only with it follow every name match.
 */
export function filterWorkspaceOptionsAsTyped<T extends WorkspaceOption>(
  worktrees: readonly T[],
  rawQuery: string
): readonly T[] {
  const query = rawQuery.trim()
  if (!query) {
    return worktrees
  }
  const texts = workspaceSearchTexts(worktrees, sharedWorkspaceNames(worktrees))
  return rankWorkspaceSearchTexts(texts, query).map((text) => text.worktree)
}

/** As typed first, then the rows that match only without accents, ranked the same way. */
export function filterWorkspaceComboboxOptions<T extends WorkspaceOption>(
  worktrees: readonly T[],
  rawQuery: string,
  sharedNames: ReadonlySet<string> = sharedWorkspaceNames(worktrees)
): readonly T[] {
  const query = rawQuery.trim()
  if (!query) {
    return worktrees
  }
  const texts = workspaceSearchTexts(worktrees, sharedNames)
  const typedMatches = rankWorkspaceSearchTexts(texts, query)
  const typedMatchSet = new Set(typedMatches)
  const foldedQuery = foldLatinAccents(query)
  const foldedTexts = texts.flatMap((text) => {
    if (typedMatchSet.has(text)) {
      return []
    }
    const name = foldLatinAccents(text.name)
    const withBranch = foldLatinAccents(text.withBranch)
    const unchanged = foldedQuery === query && name === text.name && withBranch === text.withBranch
    return unchanged ? [] : [{ worktree: text.worktree, name, withBranch }]
  })
  return [...typedMatches, ...rankWorkspaceSearchTexts(foldedTexts, foldedQuery)].map(
    (text) => text.worktree
  )
}

type SpellingMatches<T> = { typed: readonly T[]; accentOnly: readonly T[] }

/** Splits items matching as typed from those matching only without accents; each group keeps its order. */
function splitBySpelling<T>(
  items: readonly T[],
  matchesTyped: (item: T) => boolean,
  matchesFolded: (item: T) => boolean
): SpellingMatches<T> {
  const typed: T[] = []
  const accentOnly: T[] = []
  for (const item of items) {
    if (matchesTyped(item)) {
      typed.push(item)
    } else if (matchesFolded(item)) {
      accentOnly.push(item)
    }
  }
  return { typed, accentOnly }
}

/** Bots sit beside projects in the same picker, so their names match a composed query the same way. */
export function filterAutomationProjectBots<T extends { name: string }>(
  bots: readonly T[],
  rawQuery: string
): SpellingMatches<T> {
  const searchWords = toSearchWords(rawQuery)
  if (searchWords.length === 0) {
    return { typed: bots, accentOnly: [] }
  }
  const foldedWords = toSearchWords(foldPickerSearchText(rawQuery))
  return splitBySpelling(
    bots,
    (bot) => {
      const foldedName = foldSearchText(bot.name)
      return searchWords.every((word) => includesComposedSearchText(foldedName, word))
    },
    (bot) => {
      const foldedName = foldPickerSearchText(bot.name)
      return foldedWords.every((word) => includesComposedSearchText(foldedName, word))
    }
  )
}

export function filterAutomationProjectGroups<T extends { sources: readonly Repo[] }>(
  groups: readonly T[],
  rawQuery: string
): SpellingMatches<T> {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return { typed: [], accentOnly: [] }
  }
  const query = rawQuery.trim()
  if (!query) {
    return { typed: groups, accentOnly: [] }
  }
  const foldedQuery = foldPickerSearchText(query)
  const foldedSources = (sources: readonly Repo[]): Repo[] =>
    sources.map((source) => ({
      ...source,
      displayName: foldPickerSearchText(source.displayName),
      path: foldPickerSearchText(source.path)
    }))
  return splitBySpelling(
    groups,
    (group) => searchRepos(group.sources, query).length > 0,
    (group) => searchRepos(foldedSources(group.sources), foldedQuery).length > 0
  )
}
