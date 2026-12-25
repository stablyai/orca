import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'
import { compareFileNames } from '../../../../../../shared/file-listing/file-name-sort'
import {
  createFileNameFilterMatcher,
  isFileNameFilterQueryTooLarge,
  prepareFileNameFilterPaths,
  splitFileNameFilterTokens
} from '../../../../../../shared/file-listing/file-name-filter-tokens'
import {
  mapNormalizedRange,
  normalizePaletteText,
  type NormalizedText
} from '../../../../../../shared/palette-match/normalized-text'
import {
  composeQuickOpenText,
  NON_ASCII
} from '../../../../../../shared/quick-open/quick-open-path-search'
import { isDotfileRelativePath } from '../tree/file-explorer-entries'

export const NAME_MATCH_PREVIEW_LIMIT = 5

export function isNameFilterQueryTooLarge(query: string): boolean {
  return isFileNameFilterQueryTooLarge(query)
}

function getNameFilterTokens(query: string): string[] {
  return isFileNameFilterQueryTooLarge(query) ? [] : splitFileNameFilterTokens(query)
}

/** Normalized, lowercased listing paths; prepare once per listing so keystrokes only run the matcher. */
export type NameMatchCandidates = readonly {
  path: string
  lowerPath: string
  composedPath: string
}[]

export function prepareNameMatchCandidates(
  relativePaths: readonly string[],
  worktreePath: string
): NameMatchCandidates {
  const normalized: string[] = []
  for (const rawRelativePath of relativePaths) {
    const relativePath = normalizeRelativePath(rawRelativePath, worktreePath)
    if (relativePath) {
      normalized.push(relativePath)
    }
  }
  return prepareFileNameFilterPaths(normalized)
}

export type NameMatch = {
  relativePath: string
  name: string
  dir: string
  /** Git-ignored; set only after the rendered rows are checked. */
  ignored?: boolean
}

export type NameMatchResults = {
  total: number
  matches: NameMatch[]
}

type RankedPath = { relativePath: string; nameStart: number; nameHit: boolean }

function compareRanked(a: RankedPath, b: RankedPath): number {
  if (a.nameHit !== b.nameHit) {
    return a.nameHit ? -1 : 1
  }
  if (a.relativePath.length !== b.relativePath.length) {
    return a.relativePath.length - b.relativePath.length
  }
  return compareFileNames(a.relativePath, b.relativePath)
}

function getBasenameStart(relativePath: string): number {
  return relativePath.lastIndexOf('/') + 1
}

type LowerCaseUnitMap = { starts: number[]; ends: number[] }

// A few code points (e.g. İ) expand when lowercased; map each folded unit back to its visible character.
function buildLowerCaseUnitMap(name: string, lower: string): LowerCaseUnitMap | null {
  const starts: number[] = []
  const ends: number[] = []
  let nameIndex = 0
  for (const char of name) {
    const charEnd = nameIndex + char.length
    const foldedLength = char.toLowerCase().length
    for (let unit = 0; unit < foldedLength; unit += 1) {
      starts.push(nameIndex)
      ends.push(charEnd)
    }
    nameIndex = charEnd
  }
  return starts.length === lower.length ? { starts, ends } : null
}

/** Basename ranges to highlight, sorted and non-overlapping; rendered rows compute their own. */
export function getNameMatchRanges(
  name: string,
  tokens: readonly string[]
): (readonly [number, number])[] {
  const lower = name.toLowerCase()
  const unitMap = lower.length === name.length ? null : buildLowerCaseUnitMap(name, lower)
  // Only fold to name offsets when every folded unit maps back to the visible name.
  if (lower.length !== name.length && unitMap === null) {
    return []
  }
  const toNameRange = (start: number, end: number): [number, number] | null => {
    if (end <= start) {
      return null
    }
    if (unitMap === null) {
      return [start, end]
    }
    const mappedStart = unitMap.starts[start]
    const mappedEnd = unitMap.ends[end - 1]
    return mappedStart !== undefined && mappedEnd !== undefined && mappedEnd > mappedStart
      ? [mappedStart, mappedEnd]
      : null
  }
  let folded: NormalizedText | undefined
  const ranges: [number, number][] = []
  for (const token of tokens) {
    const start = lower.indexOf(token)
    if (start !== -1 && token.length > 0) {
      const range = toNameRange(start, start + token.length)
      if (range) {
        ranges.push(range)
      }
    } else if (NON_ASCII.test(token)) {
      // Like the matcher, retry composed for decomposed (NFD) names, then map back onto `name`.
      const composed = composeQuickOpenText(token)
      // Fold `lower` so case rules that read context (final sigma) agree with the matcher.
      folded ??= normalizePaletteText(lower)
      const at = folded.normalized.indexOf(composed)
      if (at !== -1) {
        const range = mapNormalizedRange(folded, at, at + composed.length)
        const mapped = toNameRange(range.start, range.end)
        if (mapped) {
          ranges.push(mapped)
        }
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1])
    } else {
      merged.push([range[0], range[1]])
    }
  }
  return merged
}

/** Filters listed files by the explorer name tokens; selects only `limit` best rows so typing never sorts the whole match set. */
export function findNameMatches({
  candidates,
  query,
  worktreePath,
  displayRootPath,
  showDotfiles,
  limit
}: {
  candidates: NameMatchCandidates
  query: string
  worktreePath: string
  displayRootPath: string
  showDotfiles: boolean
  /** null returns every match, fully sorted. */
  limit: number | null
}): NameMatchResults {
  const tokens = getNameFilterTokens(query)
  if (tokens.length === 0) {
    return { total: 0, matches: [] }
  }
  // Candidates carry composed (NFC) paths, so decomposed names still match a non-ASCII token.
  const { matches } = createFileNameFilterMatcher(tokens)
  const scoped = displayRootPath !== worktreePath
  let total = 0
  const kept: RankedPath[] = []
  for (const { path: relativePath, lowerPath, composedPath } of candidates) {
    if (!matches(lowerPath, composedPath)) {
      continue
    }
    if (
      scoped &&
      getRelativePathInsideRoot(joinPath(worktreePath, relativePath), displayRootPath) === null
    ) {
      continue
    }
    if (!showDotfiles && isDotfileRelativePath(relativePath, worktreePath)) {
      continue
    }
    total += 1
    // A longer path cannot beat a basename hit even if its own basename matches.
    const full = kept.length === limit
    if (full) {
      const last = kept.at(-1)
      if (last?.nameHit && relativePath.length > last.relativePath.length) {
        continue
      }
    }
    const nameStart = getBasenameStart(relativePath)
    // A lowercase mapping can expand a directory segment.
    const lowerName =
      lowerPath.length === relativePath.length
        ? lowerPath.slice(nameStart)
        : relativePath.slice(nameStart).toLowerCase()
    const candidate = {
      relativePath,
      nameStart,
      nameHit: matches(lowerName)
    }
    if (limit === null) {
      kept.push(candidate)
      continue
    }
    if (full && compareRanked(candidate, kept[limit - 1]) >= 0) {
      continue
    }
    let index = kept.length
    while (index > 0 && compareRanked(candidate, kept[index - 1]) < 0) {
      index -= 1
    }
    kept.splice(index, 0, candidate)
    if (kept.length > limit) {
      kept.pop()
    }
  }
  if (limit === null) {
    kept.sort(compareRanked)
  }
  return {
    total,
    matches: kept.map(({ relativePath, nameStart }) => ({
      relativePath,
      name: relativePath.slice(nameStart),
      dir: nameStart > 0 ? relativePath.slice(0, nameStart - 1) : ''
    }))
  }
}
