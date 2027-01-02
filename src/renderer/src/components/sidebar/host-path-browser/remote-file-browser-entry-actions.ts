import { translate } from '@/i18n/i18n'
import { shouldHandleTextControlPaste as isRemoteFileBrowserPathResolveTextTooLarge } from '@/lib/text-input/paste/text-control-paste'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'
import {
  driveRootOf,
  isDrivePath,
  isUncBrowsePath,
  joinHostBrowsePath
} from '#shared/file-access/host-browse-paths'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

export type DirEntry = {
  name: string
  isDirectory: boolean
}

const REMOTE_FILE_BROWSER_FILTER_QUERY_MAX_BYTES = 2 * 1024

export function isRemoteFileBrowserFilterQueryTooLarge(
  query: string,
  maxBytes = REMOTE_FILE_BROWSER_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function filterEntries(entries: DirEntry[], filter: string): DirEntry[] {
  if (isRemoteFileBrowserFilterQueryTooLarge(filter)) {
    return []
  }
  const trimmedFilter = filter.trim()
  if (!trimmedFilter) {
    return entries
  }
  const query = toComposedSearchQuery(foldSearchText(trimmedFilter))
  return entries.filter((e) => includesComposedSearchText(foldSearchText(e.name), query))
}

// Enter prefers a unique folder; otherwise a unique file shows a hint, and ambiguous matches do nothing.
type EnterAction = { type: 'navigate'; name: string } | { type: 'fileHint' } | { type: 'noop' }

export function decideEnterAction(filteredEntries: DirEntry[]): EnterAction {
  const folders = filteredEntries.filter((e) => e.isDirectory)
  if (folders.length === 1) {
    return { type: 'navigate', name: folders[0].name }
  }
  if (folders.length === 0 && filteredEntries.length > 0) {
    return { type: 'fileHint' }
  }
  return { type: 'noop' }
}

type EscAction = { type: 'clearFilter' } | { type: 'cancel' }

export function decideEscAction(filter: string): EscAction {
  return filter.length > 0 ? { type: 'clearFilter' } : { type: 'cancel' }
}

type ParsedInput =
  | { mode: 'filter'; filter: string }
  | {
      mode: 'path'
      // Resolve against the filesystem root, remote home, current directory, or Windows drive root.
      base: 'root' | 'home' | 'cwd' | 'drive'
      // Canonical `M:\` root; only set when `base` is 'drive'.
      driveRoot?: string
      // Committed segments exclude empty entries; repeated separators are invalid.
      committedSegments: string[]
      // Text after the final separator filters the preview listing.
      trailingFilter: string
      // Report repeated separators here; resolve-time errors can name the failing segment.
      invalid?: string
    }

export function isPathMode(raw: string, pathFlavor: FilesystemPathFlavor = 'posix'): boolean {
  if (raw.includes('/')) {
    return true
  }
  if (pathFlavor === 'win32' && (raw.includes('\\') || isDrivePath(raw))) {
    return true
  }
  return raw === '~' || raw === '.' || raw === '..'
}

export function shouldDeferRemoteFileBrowserPasteResolve(text: string): boolean {
  return isRemoteFileBrowserPathResolveTextTooLarge(text)
}

// Explorer's "Copy as path" adds quotes, which no Windows name can contain. The opening one is
// dropped even alone: the preview is kept while the text before the last separator stays the same,
// so the closing one must not decide which folder that is.
function withoutCopyAsPathQuotes(raw: string): string {
  const text = raw.trim()
  const unquoted = text.slice(1)
  if (!text.startsWith('"') || !(isDrivePath(unquoted) || isUncBrowsePath(unquoted))) {
    return raw
  }
  return unquoted.endsWith('"') ? unquoted.slice(0, -1) : unquoted
}

/** `\\server\share` with nothing after it: the share name may still be half typed. */
export function isUnfinishedUncShare(raw: string): boolean {
  return /^(\s*")?[\\/]{2}[^\\/]+[\\/][^\\/]+$/.test(raw)
}

export function parsePathInput(
  raw: string,
  pathFlavor: FilesystemPathFlavor = 'posix'
): ParsedInput {
  if (!isPathMode(raw, pathFlavor)) {
    // Keep the displayed input intact; filterEntries trims only for matching.
    return { mode: 'filter', filter: raw }
  }

  if (raw === '~') {
    return { mode: 'path', base: 'home', committedSegments: [], trailingFilter: '' }
  }
  if (raw === '.') {
    return { mode: 'path', base: 'cwd', committedSegments: [], trailingFilter: '' }
  }
  if (raw === '..') {
    return { mode: 'path', base: 'cwd', committedSegments: ['..'], trailingFilter: '' }
  }

  // Windows hosts separate on either slash; POSIX hosts keep backslash as a filename character.
  const path = pathFlavor === 'win32' ? withoutCopyAsPathQuotes(raw).replaceAll('\\', '/') : raw
  let base: 'root' | 'home' | 'cwd' | 'drive'
  let driveRoot: string | undefined
  let remainder: string
  const unc = pathFlavor === 'win32' ? /^(\/\/[^/]+\/[^/]+)\/?(.*)$/s.exec(path) : null
  if (pathFlavor === 'win32' && isDrivePath(path)) {
    base = 'drive'
    driveRoot = driveRootOf(path)
    remainder = path.slice(2).replace(/^\//, '')
  } else if (unc) {
    base = 'drive'
    driveRoot = `${unc[1]}/`
    remainder = unc[2]
  } else if (path.startsWith('/')) {
    base = 'root'
    remainder = path.slice(1)
  } else if (path.startsWith('~/')) {
    base = 'home'
    remainder = path.slice(2)
  } else {
    base = 'cwd'
    remainder = path
  }

  // Reject repeated separators so the resolved path agrees with the visible input.
  if (path.includes('//', unc ? 2 : 0)) {
    return {
      mode: 'path',
      base,
      driveRoot,
      committedSegments: [],
      trailingFilter: '',
      invalid: translate(
        'auto.components.sidebar.RemoteFileBrowser.invalidPathRepeatedSeparators',
        'Invalid path: repeated separators'
      )
    }
  }

  // Reject controls before directory resolution: quoting alone cannot protect line-based listings or NUL boundaries.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1F]/.test(path)) {
    return {
      mode: 'path',
      base,
      driveRoot,
      committedSegments: [],
      trailingFilter: '',
      invalid: translate(
        'auto.components.sidebar.RemoteFileBrowser.invalidPathControlCharacters',
        'Invalid path: control characters are not allowed'
      )
    }
  }

  // A trailing separator is the only legal empty segment and means no trailing filter.
  const parts = remainder === '' ? [''] : remainder.split('/')
  const trailingFilter = parts.at(-1) ?? ''
  const committedSegments = parts.slice(0, -1)

  return { mode: 'path', base, driveRoot, committedSegments, trailingFilter }
}

/** The folder a typed path names, for its host to resolve; null for no usable path or an unknown current folder. */
export function typedBrowsePath(
  raw: string,
  currentPath: string | null,
  pathFlavor: FilesystemPathFlavor
): string | null {
  if (isRemoteFileBrowserPathResolveTextTooLarge(raw)) {
    return null
  }
  const parsed = parsePathInput(raw, pathFlavor)
  if (parsed.mode !== 'path' || parsed.invalid || (parsed.base === 'cwd' && !currentPath)) {
    return null
  }
  const bases = { root: '/', home: '~', cwd: currentPath ?? '/', drive: parsed.driveRoot ?? '/' }
  let path = bases[parsed.base]
  for (const segment of [...parsed.committedSegments, parsed.trailingFilter]) {
    if (segment) {
      path = joinHostBrowsePath(path, segment, pathFlavor)
    }
  }
  return withTrailingSpaceKept(path)
}

/** Later trims drop a folder name's own trailing space unless a separator follows it. */
export function withTrailingSpaceKept(path: string): string {
  return /\s$/.test(path) ? `${path}/` : path
}

type SegmentOutcome =
  | { type: 'stay' }
  | { type: 'descend'; name: string }
  | { type: 'error'; message: string }

const equalsOrNull = (text: string, query: string): true | null => (text === query ? true : null)
const startsWithOrNull = (text: string, query: string): true | null =>
  text.startsWith(query) ? true : null

// Why: macOS lists names decomposed (NFD) while pasted paths are composed (NFC); match like the filter does.
function entryNameMatches(
  name: string,
  query: ReturnType<typeof toComposedSearchQuery>,
  match: (text: string, query: string) => true | null
): boolean {
  return matchComposedSearchText(foldSearchText(name), query, match) !== null
}

export function resolveSegmentStep(
  segment: string,
  basePath: string,
  baseEntries: DirEntry[]
): SegmentOutcome {
  if (segment === '.') {
    return { type: 'stay' }
  }
  if (segment === '..') {
    return { type: 'stay' } // caller turns this into parent navigation
  }
  // On case-sensitive hosts, literal spelling wins when entries differ only by case.
  const exact = baseEntries.find((e) => e.name === segment)
  if (exact) {
    if (exact.isDirectory) {
      return { type: 'descend', name: exact.name }
    }
    // An exact file match must not fall through to a similarly named folder.
    return {
      type: 'error',
      message: translate(
        'auto.components.sidebar.remote.file.browser.helpers.4dbd72a7d7',
        "{{value0}} isn't a directory in {{value1}}",
        { value0: segment, value1: basePath }
      )
    }
  }
  // When literal matching fails, align path resolution with the case-insensitive filter.
  const typedQuery = toComposedSearchQuery(segment)
  const query = toComposedSearchQuery(foldSearchText(segment))
  // Why: Linux can hold both Unicode spellings of a name; prefer the typed one, but never let a file hide a folder.
  const ciExact =
    baseEntries.find((e) => e.isDirectory && e.name.toLowerCase() === typedQuery.lower) ??
    baseEntries.find(
      (e) =>
        e.isDirectory &&
        matchComposedSearchText(e.name.toLowerCase(), typedQuery, equalsOrNull) !== null
    ) ??
    baseEntries.find((e) => e.isDirectory && entryNameMatches(e.name, query, equalsOrNull)) ??
    baseEntries.find((e) => entryNameMatches(e.name, query, equalsOrNull))
  if (ciExact) {
    if (ciExact.isDirectory) {
      return { type: 'descend', name: ciExact.name }
    }
    return {
      type: 'error',
      message: translate(
        'auto.components.sidebar.remote.file.browser.helpers.4dbd72a7d7',
        "{{value0}} isn't a directory in {{value1}}",
        { value0: segment, value1: basePath }
      )
    }
  }
  const dirMatches = baseEntries.filter(
    (e) => e.isDirectory && entryNameMatches(e.name, query, startsWithOrNull)
  )
  if (dirMatches.length === 1) {
    return { type: 'descend', name: dirMatches[0].name }
  }
  if (dirMatches.length > 1) {
    return {
      type: 'error',
      message: translate(
        'auto.components.sidebar.remote.file.browser.helpers.be266af66c',
        '{{value0}} matches multiple directories in {{value1}}',
        { value0: segment, value1: basePath }
      )
    }
  }
  return {
    type: 'error',
    message: translate(
      'auto.components.sidebar.remote.file.browser.helpers.4dbd72a7d7',
      "{{value0}} isn't a directory in {{value1}}",
      { value0: segment, value1: basePath }
    )
  }
}
