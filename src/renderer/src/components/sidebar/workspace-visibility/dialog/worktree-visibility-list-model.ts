import type {
  ExternalWorktreeVisibility,
  Repo,
  WorktreeVisibilityDefaults
} from '#shared/repository/repo-types'
import type { DetectedWorktree } from '#shared/worktree/types'
import {
  BUILT_IN_WORKTREE_VISIBILITY_SOURCES,
  createWorktreeVisibilitySourceMatcher,
  normalizeCustomWorktreeVisibilitySources,
  resolveCustomWorktreeVisibilitySources
} from '#shared/worktree/visibility/visibility-sources'
import { resolveConfiguredWorktreeBasePaths } from '#shared/worktree/paths/configured-worktree-base-path'
import { foldFinalSigma } from '#shared/file-listing/file-name-filter-tokens'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import {
  getRuntimePathBasename,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import {
  listWorktreeVisibilitySourceRows,
  resolveWorktreeVisibilitySourceVisibility,
  worktreeVisibilitySourceMatchKey,
  worktreeVisibilitySourceRowKey,
  type WorktreeVisibilitySourceRow
} from '../sources/worktree-visibility-source-rows'
import {
  getWorktreeVisibilitySourceProvenance,
  type WorktreeVisibilitySourceProvenance
} from '../sources/worktree-visibility-source-provenance'

const GREEK_SIGMA = /[Σσς]/

export type WorktreeVisibilityListSource = {
  key: string
  row: WorktreeVisibilitySourceRow
  visibility: ExternalWorktreeVisibility
  provenance: WorktreeVisibilitySourceProvenance | null
  /** Non-Orca worktrees discovered under this source, shown or hidden. */
  foundCount: number
  /** Added by this project, so this dialog may remove it. */
  removable: boolean
}

export type WorktreeVisibilityListItem =
  | { kind: 'source'; key: string; source: WorktreeVisibilityListSource }
  | { kind: 'worktree'; key: string; worktree: DetectedWorktree; detail: string }

export type WorktreeVisibilitySourceModel = {
  sources: WorktreeVisibilityListSource[]
  sourceKeyOf: (worktree: DetectedWorktree) => string
}

function isCountedWorktree(worktree: DetectedWorktree): boolean {
  return !worktree.selectedCheckout && worktree.ownership !== 'orca-managed'
}

export function buildWorktreeVisibilitySourceModel(
  repo: Repo,
  worktrees: readonly DetectedWorktree[],
  visibilityDefaults: WorktreeVisibilityDefaults,
  removableSourceIds: ReadonlySet<string>
): WorktreeVisibilitySourceModel {
  const customSources =
    normalizeCustomWorktreeVisibilitySources(
      resolveCustomWorktreeVisibilitySources(repo, visibilityDefaults)
    ) ?? []
  const repoCustomSourceIds = new Set(
    normalizeCustomWorktreeVisibilitySources(repo.customWorktreeVisibilitySources)?.map(
      (source) => source.id
    ) ?? []
  )
  const classify = createWorktreeVisibilitySourceMatcher(
    [repo.path, ...worktrees.map((worktree) => worktree.path)],
    customSources,
    resolveConfiguredWorktreeBasePaths(repo)
  )
  const rows = listWorktreeVisibilitySourceRows(customSources)
  const knownKeys = new Set(rows.map(worktreeVisibilitySourceRowKey))
  // Why the fallback: a host may still report a custom source this project no longer lists.
  const sourceKeyOf = (worktree: DetectedWorktree): string => {
    const key = worktreeVisibilitySourceMatchKey(
      worktree.visibilitySource ?? classify(worktree.path)
    )
    return knownKeys.has(key) ? key : 'other'
  }
  const counts = new Map<string, number>()
  for (const worktree of worktrees) {
    if (isCountedWorktree(worktree)) {
      const key = sourceKeyOf(worktree)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const sources = rows.map((row) => {
    const key = worktreeVisibilitySourceRowKey(row)
    return {
      key,
      row,
      visibility: resolveWorktreeVisibilitySourceVisibility(
        repo,
        row,
        visibilityDefaults,
        repoCustomSourceIds
      ),
      provenance: getWorktreeVisibilitySourceProvenance(
        repo,
        row,
        visibilityDefaults,
        repoCustomSourceIds
      ),
      foundCount: counts.get(key) ?? 0,
      removable: row.kind === 'custom' && removableSourceIds.has(row.source.id)
    }
  })
  return { sources, sourceKeyOf }
}

/** Sources holding hidden worktrees lead, so the rows a user came for sit at the top. */
export function freezeWorktreeVisibilitySourceOrder(
  sources: readonly WorktreeVisibilityListSource[],
  hiddenKeys: ReadonlySet<string>
): string[] {
  return [
    ...sources.filter((source) => hiddenKeys.has(source.key)),
    ...sources.filter((source) => !hiddenKeys.has(source.key))
  ].map((source) => source.key)
}

function orderSources(
  sources: readonly WorktreeVisibilityListSource[],
  frozenOrder: readonly string[] | null
): WorktreeVisibilityListSource[] {
  if (!frozenOrder) {
    return [...sources]
  }
  const rank = new Map(frozenOrder.map((key, index) => [key, index]))
  // Sources added while open keep their natural place after the frozen ones.
  return [...sources].sort((a, b) => (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity))
}

function sourceRootPath(repo: Repo, row: WorktreeVisibilitySourceRow): string | null {
  if (row.kind === 'custom') {
    return row.source.rootPath
  }
  if (row.kind === 'built-in') {
    const segments = BUILT_IN_WORKTREE_VISIBILITY_SOURCES.find(
      (source) => source.id === row.id
    )?.relativeRootSegments
    return segments ? [repo.path.replace(/[\\/]+$/, ''), ...segments].join('/') : null
  }
  return null
}

// Why NFC: macOS can list a folder decomposed (NFD) while its branch keeps the typed form.
// Why \s: Git allows non-ASCII spaces such as U+3000 in a branch name.
function comparableName(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFC')
    .replace(/(?:[^a-z0-9\u0080-\uffff]|\s)+/g, '-')
}

/** The path worth reading next to the name: relative to its source, empty when it only repeats the name. */
export function getHiddenWorktreeDetail(
  repo: Repo,
  row: WorktreeVisibilitySourceRow,
  worktree: DetectedWorktree
): string {
  const root = sourceRootPath(repo, row)
  const insideSource = root ? relativePathInsideRoot(root, worktree.path) : null
  if (insideSource) {
    // Folders are usually the branch with separators flattened (`fix/x` → `fix-x`): that repeats the name.
    const name = comparableName(worktree.displayName)
    return comparableName(insideSource) === name ||
      comparableName(getRuntimePathBasename(insideSource)) === name
      ? ''
      : insideSource
  }
  return relativePathInsideRoot(repo.path, worktree.path) || worktree.path
}

export function buildWorktreeVisibilityListItems({
  repo,
  model,
  hidden,
  query,
  frozenOrder
}: {
  repo: Repo
  model: WorktreeVisibilitySourceModel
  hidden: readonly DetectedWorktree[]
  query: string
  frozenOrder: readonly string[] | null
}): WorktreeVisibilityListItem[] {
  const trimmedQuery = query.trim()
  const foldSigma = GREEK_SIGMA.test(trimmedQuery)
  const searchQuery = toComposedSearchQuery(
    foldSigma ? foldFinalSigma(trimmedQuery.toLowerCase()) : trimmedQuery
  )
  const matchesSearch = (text: string): boolean => {
    const lower = text.toLowerCase()
    return includesComposedSearchText(foldSigma ? foldFinalSigma(lower) : lower, searchQuery)
  }
  const bySource = new Map<string, DetectedWorktree[]>()
  for (const worktree of hidden) {
    if (
      searchQuery.lower &&
      !matchesSearch(worktree.displayName) &&
      !matchesSearch(worktree.path)
    ) {
      continue
    }
    const key = model.sourceKeyOf(worktree)
    const group = bySource.get(key)
    if (group) {
      group.push(worktree)
    } else {
      bySource.set(key, [worktree])
    }
  }
  const items: WorktreeVisibilityListItem[] = []
  for (const source of orderSources(model.sources, frozenOrder)) {
    const group = bySource.get(source.key) ?? []
    // While searching, a source without matches is noise.
    if (searchQuery.lower && group.length === 0) {
      continue
    }
    items.push({ kind: 'source', key: `source:${source.key}`, source })
    for (const worktree of group) {
      items.push({
        kind: 'worktree',
        key: `worktree:${worktree.path}`,
        worktree,
        detail: getHiddenWorktreeDetail(repo, source.row, worktree)
      })
    }
  }
  return items
}

/** A custom root as heading text: the parent (shortened first) and the folder (kept). */
export function splitWorktreeSourceRootForDisplay(rootPath: string): {
  head: string
  folder: string
} {
  const trimmed = rootPath.replace(/[\\/]+$/, '')
  // A filesystem root such as `/` or `C:\` has no parent to shorten: show it whole.
  if (!/[\\/]/.test(trimmed)) {
    return { head: '', folder: rootPath }
  }
  const folder = getRuntimePathBasename(trimmed)
  return { head: trimmed.slice(0, trimmed.length - folder.length), folder }
}
