import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { isNewWorkspaceProjectOptionQueryTooLarge } from '@/lib/workspace/creation/new-workspace-project-options'
import { foldProjectHostText, matchProjectHostQuery } from '#shared/project-host-query'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  mapNormalizedRange,
  normalizePaletteText,
  type NormalizedText
} from '#shared/palette-match/normalized-text'
import { NON_ASCII } from '#shared/quick-open/quick-open-path-search'
import { compareDisplayName } from '#shared/worktree/display-name-order'

export type ScoredProjectOption = {
  option: NewWorkspaceProjectOption
  score: number
  nameHits: readonly number[]
  detailHits: readonly number[]
}

type FoldedProjectOption = { name: NormalizedText; detail: NormalizedText }

// Keyed by option identity: the picker's memoized options keep the same objects across keystrokes,
// so a name is folded once per options rebuild rather than on every keystroke.
const foldedOptions = new WeakMap<NewWorkspaceProjectOption, FoldedProjectOption>()

function foldProjectOption(option: NewWorkspaceProjectOption): FoldedProjectOption {
  const cached = foldedOptions.get(option)
  if (cached) {
    return cached
  }
  const folded = {
    name: normalizePaletteText(option.displayName),
    detail: normalizePaletteText(option.detail)
  }
  foldedOptions.set(option, folded)
  return folded
}

function substringHits(haystack: string, query: string): number[] | null {
  const at = haystack.indexOf(query)
  return at === -1 ? null : Array.from({ length: query.length }, (_, offset) => at + offset)
}

function subsequenceHits(haystack: string, query: string): number[] | null {
  const hits: number[] = []
  let cursor = 0
  for (const char of query) {
    const found = haystack.indexOf(char, cursor)
    if (found === -1) {
      return null
    }
    hits.push(found)
    cursor = found + 1
  }
  return hits
}

/** Allow loose subsequences only in names; detail text would create noisy matches such as scr in hosts configured. */
function nameHitsFor(name: string, query: string): number[] | null {
  return substringHits(name, query) ?? subsequenceHits(name, query)
}

/** Expand folded hits to whole original clusters so a highlight never splits a syllable or base+mark. */
function originalHits(text: NormalizedText, hits: readonly number[]): readonly number[] {
  if (!text.starts) {
    return hits
  }
  const original = new Set<number>()
  for (const hit of hits) {
    const { start, end } = mapNormalizedRange(text, hit, hit + 1)
    for (let index = start; index < end; index += 1) {
      original.add(index)
    }
  }
  return [...original]
}

function nameScore(name: string, hits: readonly number[]): number {
  const first = hits[0] ?? 0
  const contiguous = (hits.at(-1) ?? first) - first === hits.length - 1
  const boundary = first === 0 || /[^a-z0-9]/i.test(name[first - 1] ?? '')
  const base = contiguous ? (first === 0 ? 900 : boundary ? 780 : 700) : 420
  return base - name.length * 0.4
}

type NameMatch = { score: number; hits: readonly number[] }

/** lower is the plain query the fold retries after; for an ASCII query, folded is the same. */
type FoldedQuery = { lower: string; folded: string }

/** Retry a plain miss on the NFC fold so a typed composed query finds a macOS-decomposed (NFD) name. */
function foldedHits(
  text: NormalizedText,
  lowerText: string,
  query: FoldedQuery,
  match: (haystack: string, query: string) => number[] | null
): number[] | null {
  // Fold left both sides unchanged: the retry would repeat the plain miss. A fold that moved
  // offsets is not a retry, since the plain match was skipped.
  if (!text.starts && text.normalized === lowerText && query.folded === query.lower) {
    return null
  }
  return match(text.normalized, query.folded)
}

/** Score on folded offsets, where boundary and length match the composed name, then widen hits for display. */
function foldedNameMatch(
  name: NormalizedText,
  lowerName: string,
  query: FoldedQuery
): NameMatch | null {
  const hits = foldedHits(name, lowerName, query, nameHitsFor)
  return hits && { score: nameScore(name.normalized, hits), hits: originalHits(name, hits) }
}

function foldedDetailHits(
  detail: NormalizedText,
  lowerDetail: string,
  query: FoldedQuery
): readonly number[] | null {
  const hits = foldedHits(detail, lowerDetail, query, substringHits)
  return hits && originalHits(detail, hits)
}

function scoreOption(
  option: NewWorkspaceProjectOption,
  recency: number,
  lowerQuery: string,
  foldedQuery: FoldedQuery | null
): ScoredProjectOption | null {
  const lowerName = option.displayName.toLowerCase()
  const lowerDetail = option.detail.toLowerCase()
  // İ lowercases to two code units, so plain offsets after it miss the shown letters; the fold maps them back.
  const nameShifts = lowerName.length !== option.displayName.length
  const detailShifts = lowerDetail.length !== option.detail.length
  const plainNameHits = nameShifts ? null : nameHitsFor(lowerName, lowerQuery)
  let name: NameMatch | null = plainNameHits && {
    score: nameScore(option.displayName, plainNameHits),
    hits: plainNameHits
  }
  let detailHits: readonly number[] | null = detailShifts
    ? null
    : substringHits(lowerDetail, lowerQuery)
  // Plain match first per field so cafe still finds a decomposed Café; the fold only rescues
  // misses of a non-ASCII query and matches the fields whose lowercase shifts.
  if ((foldedQuery || nameShifts || detailShifts) && (!name || !detailHits)) {
    const folded = foldProjectOption(option)
    const query = foldedQuery ?? { lower: lowerQuery, folded: lowerQuery }
    name ??= foldedNameMatch(folded.name, lowerName, query)
    detailHits ??= foldedDetailHits(folded.detail, lowerDetail, query)
  }
  if (!name && !detailHits) {
    return null
  }
  return {
    option,
    score: (name?.score ?? 260) + recency,
    nameHits: name?.hits ?? [],
    detailHits: detailHits ?? []
  }
}

function matchesNamedHost(option: NewWorkspaceProjectOption, query: string): boolean {
  if (option.kind !== 'project' || !option.hostLabels) {
    return false
  }
  const match = matchProjectHostQuery(query, {
    name: option.displayName,
    detail: option.detail,
    hostLabels: option.hostLabels
  })
  if (!match) {
    return false
  }
  // A checkout's detail already names its host, so "build orca" matches without host words left over.
  const words = foldProjectHostText(query).split(/\s+/)
  return (
    match.hostIndexes !== null ||
    option.hostLabels.some((label) =>
      words.some((word) => foldProjectHostText(label).includes(word))
    )
  )
}

/** Rank matches with most-recent-first IDs breaking ties and ordering empty queries. */
function rankProjectOptions(
  options: readonly NewWorkspaceProjectOption[],
  rawQuery: string,
  recentIds: readonly string[]
): ScoredProjectOption[] {
  if (isNewWorkspaceProjectOptionQueryTooLarge(rawQuery)) {
    return []
  }
  const trimmed = rawQuery.trim()
  const lower = trimmed.toLowerCase()
  const nonAscii = NON_ASCII.test(lower)
  const foldedQuery: FoldedQuery | null = nonAscii
    ? { lower, folded: normalizePaletteText(trimmed).normalized }
    : null
  const scored: ScoredProjectOption[] = []
  // Ranked after every name or detail hit, whatever their recency: the host only narrows which projects stay.
  const hostOnly: ScoredProjectOption[] = []
  const recencyById = new Map<string, number>()
  for (const option of options) {
    const recentAt = recentIds.indexOf(option.id)
    const recency = recentAt === -1 ? 0 : 32 - recentAt * 4
    if (recentAt !== -1) {
      recencyById.set(option.id, recency)
    }
    if (lower.length === 0) {
      scored.push({ option, score: recency, nameHits: [], detailHits: [] })
      continue
    }
    const match = scoreOption(option, recency, lower, foldedQuery)
    if (match) {
      scored.push(match)
    } else if (matchesNamedHost(option, lower)) {
      hostOnly.push({ option, score: recency, nameHits: [], detailHits: [] })
    }
  }
  return [...rankScored(scored, recencyById), ...rankScored(hostOnly, recencyById)]
}

function rankScored(
  scored: ScoredProjectOption[],
  recencyById: ReadonlyMap<string, number>
): ScoredProjectOption[] {
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      compareDisplayName(a.option.displayName, b.option.displayName) ||
      a.option.detail.localeCompare(b.option.detail)
  )
  return liftUsedAboveEqualUnused(scored, recencyById)
}

/** A negative recency only orders used projects among themselves, so it alone cannot sink one below an equal unused match. */
function liftUsedAboveEqualUnused(
  ranked: readonly ScoredProjectOption[],
  recencyById: ReadonlyMap<string, number>
): ScoredProjectOption[] {
  const unused = ranked.filter((match) => !recencyById.has(match.option.id))
  const merged: ScoredProjectOption[] = []
  let nextUnused = 0
  for (const match of ranked) {
    const recency = recencyById.get(match.option.id)
    if (recency === undefined) {
      continue
    }
    const scoreWithoutPenalty = match.score - Math.min(0, recency)
    while (nextUnused < unused.length && unused[nextUnused].score > scoreWithoutPenalty) {
      merged.push(unused[nextUnused])
      nextUnused += 1
    }
    merged.push(match)
  }
  return [...merged, ...unused.slice(nextUnused)]
}

export type ProjectOptionSection = {
  key: 'pinned' | 'recent' | 'projects' | 'folders' | 'results'
  heading: string | null
  items: ScoredProjectOption[]
}

/** Below this a list is scannable, so sections are chrome rather than help. */
const SECTION_THRESHOLD = 6
const RECENT_LIMIT = 4

/** Use one unlabelled list while searching so sections cannot reorder ranked results. */
function sectionProjectOptions(
  matches: readonly ScoredProjectOption[],
  query: string,
  recentIds: readonly string[],
  recentLimit: number,
  pinnedIds: readonly string[],
  t: Translate = translate
): ProjectOptionSection[] {
  const pinnedSet = new Set(pinnedIds)
  const pinned = matches.filter((m) => pinnedSet.has(m.option.id))
  if (query.trim() !== '' || (pinned.length === 0 && matches.length < SECTION_THRESHOLD)) {
    return [{ key: 'results', heading: null, items: [...matches] }]
  }
  if (pinned.length > 0) {
    const byId = new Map(pinned.map((match) => [match.option.id, match]))
    const unpinned = matches.filter((m) => !pinnedSet.has(m.option.id))
    return [
      {
        key: 'pinned',
        heading: t('startPage.pinnedProjects', 'Pinned'),
        items: pinnedIds.flatMap((id) => byId.get(id) ?? [])
      },
      ...sectionUnpinnedOptions(unpinned, recentIds, recentLimit, t)
    ]
  }
  return sectionUnpinnedOptions(matches, recentIds, recentLimit, t)
}

function sectionUnpinnedOptions(
  matches: readonly ScoredProjectOption[],
  recentIds: readonly string[],
  recentLimit: number,
  t: Translate
): ProjectOptionSection[] {
  const recentSet = new Set(
    recentIds.filter((id) => matches.some((m) => m.option.id === id)).slice(0, recentLimit)
  )
  const recent = recentIds.flatMap((id) =>
    recentSet.has(id) ? matches.filter((m) => m.option.id === id) : []
  )
  const sections: ProjectOptionSection[] = [
    {
      key: 'recent',
      heading: t('auto.components.new.workspace.projectCombobox.recentHeading', 'Recent'),
      items: recent
    },
    {
      key: 'projects',
      heading: t('auto.components.new.workspace.projectCombobox.projectsHeading', 'Projects'),
      items: matches.filter((m) => m.option.kind === 'project' && !recentSet.has(m.option.id))
    },
    {
      key: 'folders',
      heading: t('auto.components.new.workspace.projectCombobox.foldersHeading', 'Folders'),
      // Exclude recent rows from folders too; duplicate options would desynchronize arming/rendering.
      items: matches.filter((m) => m.option.kind === 'project-group' && !recentSet.has(m.option.id))
    }
  ]
  return sections.filter((section) => section.items.length > 0)
}

/** Every row in display order. */
export function projectComboboxSections(
  options: readonly NewWorkspaceProjectOption[],
  query: string,
  recentIds: readonly string[],
  recentLimit = RECENT_LIMIT,
  pinnedIds: readonly string[] = []
): ProjectOptionSection[] {
  return sectionProjectOptions(
    rankProjectOptions(options, query, recentIds),
    query,
    recentIds,
    recentLimit,
    pinnedIds
  )
}

/** Ids whose displayName repeats — those rows can't be read by name alone. */
export function getAmbiguousProjectOptionIds(
  options: readonly NewWorkspaceProjectOption[]
): Set<string> {
  const counts = new Map<string, number>()
  for (const option of options) {
    counts.set(option.displayName, (counts.get(option.displayName) ?? 0) + 1)
  }
  return new Set(
    options.filter((o) => (counts.get(o.displayName) ?? 0) > 1).map((option) => option.id)
  )
}
