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

/**
 * Folder candidates: every ancestor of a listed file, plus directories supplied by the caller.
 * File listings omit directories on every host, so empty folders come from that extra list.
 */
export function prepareFolderMatchCandidates(
  files: NameMatchCandidates,
  listedFolders: readonly string[],
  worktreePath: string
): NameMatchCandidates {
  const folders = new Set<string>()
  for (const { path } of files) {
    let end = path.lastIndexOf('/')
    while (end > 0) {
      const folder = path.slice(0, end)
      // Siblings share ancestors, so stop at the first one already collected.
      if (folders.has(folder)) {
        break
      }
      folders.add(folder)
      end = path.lastIndexOf('/', end - 1)
    }
  }
  for (const rawFolder of listedFolders) {
    const folder = normalizeRelativePath(rawFolder, worktreePath)
    if (folder) {
      folders.add(folder)
    }
  }
  return prepareFileNameFilterPaths([...folders])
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

/** Basename ranges to highlight, sorted and non-overlapping; rendered rows compute their own. */
export function getNameMatchRanges(
  name: string,
  tokens: readonly string[]
): (readonly [number, number])[] {
  const lower = name.toLowerCase()
  // Case folding that changes length would misalign ranges with the visible name.
  if (lower.length !== name.length) {
    return []
  }
  let folded: NormalizedText | undefined
  const ranges: [number, number][] = []
  for (const token of tokens) {
    const start = lower.indexOf(token)
    if (start !== -1 && token.length > 0) {
      ranges.push([start, start + token.length])
    } else if (NON_ASCII.test(token)) {
      // Like the matcher, retry composed for decomposed (NFD) names, then map back onto `name`.
      const composed = composeQuickOpenText(token)
      // Fold `lower` so case rules that read context (final sigma) agree with the matcher.
      folded ??= normalizePaletteText(lower)
      const at = folded.normalized.indexOf(composed)
      if (at !== -1) {
        const range = mapNormalizedRange(folded, at, at + composed.length)
        ranges.push([range.start, range.end])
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
  limit,
  kind = 'file'
}: {
  candidates: NameMatchCandidates
  query: string
  worktreePath: string
  displayRootPath: string
  showDotfiles: boolean
  /** null returns every match, fully sorted. */
  limit: number | null
  /** Folders must hit a token in their own name, so a match never lists every folder beneath it. */
  kind?: 'file' | 'folder'
}): NameMatchResults {
  const tokens = getNameFilterTokens(query)
  if (tokens.length === 0) {
    return { total: 0, matches: [] }
  }
  // Candidates carry composed (NFC) paths, so decomposed names still match a non-ASCII token.
  const { matches } = createFileNameFilterMatcher(tokens)
  const tokenMatchers =
    kind === 'folder' ? tokens.map((token) => createFileNameFilterMatcher([token]).matches) : []
  const scoped = displayRootPath !== worktreePath
  let total = 0
  const kept: RankedPath[] = []
  for (const { path: relativePath, lowerPath, composedPath } of candidates) {
    if (!matches(lowerPath, composedPath)) {
      continue
    }
    if (scoped) {
      const insideRoot = getRelativePathInsideRoot(
        joinPath(worktreePath, relativePath),
        displayRootPath
      )
      // The scope root has no tree row of its own to reveal.
      if (insideRoot === null || (kind === 'folder' && insideRoot === '')) {
        continue
      }
    }
    if (!showDotfiles && isDotfileRelativePath(relativePath, worktreePath)) {
      continue
    }
    const nameStart = getBasenameStart(relativePath)
    const lowerName = relativePath.slice(nameStart).toLowerCase()
    if (kind === 'folder' && !tokenMatchers.some((tokenMatches) => tokenMatches(lowerName))) {
      continue
    }
    total += 1
    const candidate = {
      relativePath,
      nameStart,
      nameHit: matches(lowerName)
    }
    if (limit === null) {
      kept.push(candidate)
      continue
    }
    if (kept.length === limit && compareRanked(candidate, kept[limit - 1]) >= 0) {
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
