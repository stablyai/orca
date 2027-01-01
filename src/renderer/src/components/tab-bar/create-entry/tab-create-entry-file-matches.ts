import {
  composeQuickOpenText,
  lowerQuickOpenText,
  NON_ASCII,
  QuickOpenPathRanker,
  rankQuickOpenFiles,
  type QuickOpenIndexedFile
} from '#shared/quick-open/quick-open-path-search'
import type { QuickOpenQueryTarget } from '#shared/quick-open/quick-open-query-target'

export type ExistingFileMatch = {
  kind: 'existing-file'
  matchKind: 'exact-path' | 'exact-basename' | 'literal-basename' | 'fuzzy'
  relativePath: string
  /** Set when the query also names a line. */
  location?: QuickOpenQueryTarget
}

function normalizeFileMatchQuery(query: string): string {
  return query.trim().replace(/\\/g, '/')
}

// Pre-#67761 keys, copied from the parent of d950baf3f6603 (plan.md §2.1).
export function oldQueryKey(query: string): string {
  return composeQuickOpenText(normalizeFileMatchQuery(query).toLowerCase())
}

export function oldPathKey(path: string): string {
  const slashed = path.includes('\\') ? path.replace(/\\/g, '/') : path
  return NON_ASCII.test(path)
    ? composeQuickOpenText(composeQuickOpenText(slashed).toLowerCase())
    : slashed.toLowerCase()
}

export function oldBasenameKey(path: string): string {
  const key = oldPathKey(path)
  const nameEnd = key.endsWith('/') ? key.length - 1 : key.length
  return key.slice(key.lastIndexOf('/', nameEnd - 1) + 1, nameEnd)
}

function preferOldKeyMatches(
  matches: ExistingFileMatch[],
  oldKey: (path: string) => string,
  oldQuery: string
): ExistingFileMatch[] {
  const hit = (match: ExistingFileMatch) => oldKey(match.relativePath) === oldQuery
  return [...matches.filter(hit), ...matches.filter((match) => !hit(match))]
}

function hasPathSeparator(query: string): boolean {
  return /[\\/]/.test(query)
}

function hasFilenameExtension(query: string): boolean {
  return /(?:^|[\\/])[^\\/]+\.[^\\/]+$/.test(query.trim())
}

// Without path/extension syntax, multi-word queries have settled search precedence over file matches.
export function isUnambiguousSearchQuery(query: string): boolean {
  const trimmed = query.trim()
  return /\s/.test(trimmed) && !hasPathSeparator(trimmed) && !hasFilenameExtension(trimmed)
}

export function isLikelyNewFileIntent(query: string): boolean {
  const trimmed = query.trim()
  if (hasPathSeparator(trimmed)) {
    return true
  }
  if (/\s/.test(trimmed)) {
    return false
  }
  return hasFilenameExtension(trimmed) || /^\.[^.].*$/.test(trimmed)
}

/** Tools print paths from their own folder, so `src/app.ts` also names `packages/web/src/app.ts`. */
export function isFileNamedBy(query: string, { relativePath }: ExistingFileMatch): boolean {
  const path = lowerQuickOpenText(normalizeFileMatchQuery(query)).replace(/^\.\//, '')
  return `/${lowerQuickOpenText(relativePath)}`.endsWith(`/${path}`)
}

function findLiteralFilenameMatches(
  query: string,
  files: readonly QuickOpenIndexedFile[],
  limit: number
): ExistingFileMatch[] {
  // Natural ordering avoids arbitrary fuzzy scores among literal filename matches.
  const ranker = new QuickOpenPathRanker('', limit)
  const seen = new Set<string>()
  for (const file of files) {
    if (file.lowerFilename.includes(query) && !seen.has(file.path)) {
      seen.add(file.path)
      ranker.consider(file.path)
    }
  }
  return ranker.result().paths.map((relativePath) => ({
    kind: 'existing-file',
    matchKind: 'literal-basename',
    relativePath
  }))
}

function dedupeMatches(matches: ExistingFileMatch[]): ExistingFileMatch[] {
  const seen = new Set<string>()
  return matches.filter((match) => {
    if (seen.has(match.relativePath)) {
      return false
    }
    seen.add(match.relativePath)
    return true
  })
}

export function findExistingFileMatches(
  query: string,
  indexedFiles: readonly QuickOpenIndexedFile[],
  limit: number
): ExistingFileMatch[] {
  const normalizedQuery = normalizeFileMatchQuery(query)
  if (!normalizedQuery || limit <= 0) {
    return []
  }
  const lowerQuery = lowerQuickOpenText(normalizedQuery)
  const oldQuery = oldQueryKey(query)
  const exactPathMatches = preferOldKeyMatches(
    indexedFiles
      .filter((file) => file.lowerPath === lowerQuery)
      .map((file) => ({
        kind: 'existing-file' as const,
        matchKind: 'exact-path' as const,
        relativePath: file.path
      })),
    oldPathKey,
    oldQuery
  )
  const exactBasenameMatches = preferOldKeyMatches(
    indexedFiles
      .filter((file) => file.lowerFilename === lowerQuery)
      .map((file) => ({
        kind: 'existing-file' as const,
        matchKind: 'exact-basename' as const,
        relativePath: file.path
      })),
    oldBasenameKey,
    oldQuery
  )
  const exactMatches = dedupeMatches([...exactPathMatches, ...exactBasenameMatches])
  if (exactMatches.length >= limit) {
    return exactMatches.slice(0, limit)
  }
  const preferFilenames = !isLikelyNewFileIntent(normalizedQuery) && !/\s/.test(normalizedQuery)
  const preferredMatches = preferFilenames
    ? dedupeMatches([
        ...exactMatches,
        ...findLiteralFilenameMatches(lowerQuery, indexedFiles, limit)
      ])
    : exactMatches
  if (preferredMatches.length >= limit) {
    return preferredMatches.slice(0, limit)
  }
  const fuzzyMatches = rankQuickOpenFiles(normalizedQuery, indexedFiles, limit).map((file) => ({
    kind: 'existing-file' as const,
    matchKind: 'fuzzy' as const,
    relativePath: file.path
  }))

  return dedupeMatches([...preferredMatches, ...fuzzyMatches]).slice(0, limit)
}
