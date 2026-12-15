import type { FileSearchError } from '@/store/slices/editor/types/file-search-worktree-state'
import type {
  SearchFileResult,
  SearchResult
} from '../../../../../../shared/file-search/code-search-types'
import type { SearchRow } from '../content-search/search-rows'
import type { NameMatch, NameMatchResults } from './name-match-results'

export const TEXT_MATCH_COUNT_CAP = 1000
export const COMBINED_SEARCH_LISTBOX_ID = 'file-explorer-combined-search-results'
/** Highlights the first text result once it arrives, after the Search text row started the scan. */
export const TEXT_FIRST_ACTIVE_KEY = 'text-first'
export const SEARCH_TEXT_ROW_KEY = 'search-text'

export function getCombinedSearchOptionId(index: number): string {
  return `${COMBINED_SEARCH_LISTBOX_ID}-${index}`
}

export type CombinedSearchHeadRow =
  | { type: 'section'; section: 'files' | 'folders' | 'text'; count: string }
  | { type: 'name'; match: NameMatch }
  | { type: 'folder'; match: NameMatch }
  | { type: 'show-all'; total: number; section?: 'folders' }
  | { type: 'no-results' }
  | { type: 'error'; section: 'files' | 'text'; message: string; muted?: boolean }
  /** A capped source returned no rows it can show; more specific text would find them. */
  | { type: 'refine'; section: 'files' | 'text' }
  /** Starts the text scan; typing alone never does. */
  | { type: 'search-text' }
  /** Holds the Search text row's slot while its scan runs. */
  | { type: 'text-pending' }
  /** One section settled without matches while the other may still have some. */
  | { type: 'empty'; section: 'files' | 'text' }

export type CombinedSearchRow = CombinedSearchHeadRow | SearchRow

export type CombinedSearchRowModel = {
  count: number
  getRow: (index: number) => CombinedSearchRow | undefined
  getKey: (index: number) => string
  /** Row index for a key, or -1; arrow keys resolve the highlight through this instead of scanning. */
  indexOfKey: (key: string) => number
}

export function formatTextMatchCount(
  result: Pick<SearchResult, 'totalMatches' | 'truncated'>
): string {
  if (result.totalMatches >= TEXT_MATCH_COUNT_CAP) {
    return `${TEXT_MATCH_COUNT_CAP}+`
  }
  return result.truncated ? `${result.totalMatches}+` : String(result.totalMatches)
}

const fileMaxLineDigitsCache = new WeakMap<SearchFileResult, number>()

export function formatScopeHeadingPath(scopePath: string): string {
  const segments = scopePath.split(/[\\/]+/).filter(Boolean)
  if (segments.length <= 2) {
    return scopePath
  }
  const sep = scopePath.includes('\\') && !scopePath.includes('/') ? '\\' : '/'
  return `…${sep}${segments.slice(-2).join(sep)}`
}

export function getFileLineNumberDigits(fileResult: SearchFileResult): number {
  const cached = fileMaxLineDigitsCache.get(fileResult)
  if (cached !== undefined) {
    return cached
  }
  let maxLine = 0
  for (const match of fileResult.matches) {
    if (match.line > maxLine) {
      maxLine = match.line
    }
  }
  const digits = Math.max(1, String(maxLine).length)
  fileMaxLineDigitsCache.set(fileResult, digits)
  return digits
}

/** Names lead; text rows stay in their own array so a keystroke never copies thousands of match rows. */
export function createCombinedSearchRows({
  names,
  folders = null,
  nameQuerySkipped = false,
  textIntent = true,
  canSearchText = false,
  textResult,
  textRows,
  textPending,
  namesError = null,
  textError = null,
  textNotice = null
}: {
  /** null while the name listing is still loading. */
  names: (NameMatchResults & { truncated?: boolean }) | null
  /** Folders named by the query. `pending` means the directory walk has not finished. */
  folders?: (NameMatchResults & { truncated?: boolean; pending?: boolean }) | null
  /** The name query was too large to list, so its zero is not a miss. */
  nameQuerySkipped?: boolean
  /** The user asked for text matches; without it no text outcome is shown. */
  textIntent?: boolean
  /** The query is long enough for the Search text row. */
  canSearchText?: boolean
  /** null when text search has nothing current to show. */
  textResult: SearchResult | null
  textRows: readonly SearchRow[]
  /** A text search for this query is debouncing or running. */
  textPending: boolean
  namesError?: string | null
  textError?: FileSearchError | null
  /** A known limit (scan skipped), shown muted rather than as a failure. */
  textNotice?: string | null
}): CombinedSearchRowModel {
  const head: CombinedSearchHeadRow[] = []
  // Folder results come from their own walk, so a file-list error does not hide them.
  const hasFolders = !nameQuerySkipped && folders != null && folders.total > 0
  const foldersPending = folders?.pending === true
  const namesSettledEmpty =
    names !== null && !nameQuerySkipped && !namesError && names.total === 0 && !names.truncated
  // Pending dominates: no earlier generation's rows or messages show while a scan runs.
  const textMessage = textPending ? null : (textError ?? textNotice)
  const tail = !textPending && !textMessage && textResult && textRows.length > 0 ? textRows : []
  const textSettledEmpty =
    !textPending &&
    !textMessage &&
    textResult !== null &&
    textRows.length === 0 &&
    textResult.totalMatches === 0 &&
    !textResult.truncated
  // A complete miss on both halves; without text intent the text half never ran, so it is no miss.
  if (textIntent && namesSettledEmpty && !hasFolders && !foldersPending && textSettledEmpty) {
    head.push({ type: 'no-results' })
    return createModel(head, [])
  }

  if (namesError) {
    head.push({ type: 'section', section: 'files', count: '' })
    head.push({ type: 'error', section: 'files', message: namesError })
  } else if (nameQuerySkipped) {
    // The listing never ran for this query, so the Files section has nothing true to say.
  } else if (names && names.total === 0 && names.truncated) {
    // An empty section shows no count; '0+' would read as nonsense next to the refine hint.
    head.push({ type: 'section', section: 'files', count: '' })
    head.push({ type: 'refine', section: 'files' })
  } else if (names && names.total > 0) {
    head.push({
      type: 'section',
      section: 'files',
      count: names.truncated ? `${names.total}+` : String(names.total)
    })
    for (const match of names.matches) {
      head.push({ type: 'name', match })
    }
    if (names.total > names.matches.length) {
      head.push({ type: 'show-all', total: names.total })
    }
  } else if (namesSettledEmpty && !hasFolders && !foldersPending) {
    head.push({ type: 'section', section: 'files', count: '' })
    head.push({ type: 'empty', section: 'files' })
  }

  if (folders && hasFolders) {
    const folderCount = folders.truncated ? `${folders.total}+` : String(folders.total)
    head.push({ type: 'section', section: 'folders', count: folderCount })
    for (const match of folders.matches) {
      head.push({ type: 'folder', match })
    }
    if (folders.total > folders.matches.length) {
      head.push({ type: 'show-all', total: folders.total, section: 'folders' })
    }
  }

  if (textPending) {
    head.push({ type: 'text-pending' })
  } else if (textMessage) {
    head.push({ type: 'section', section: 'text', count: '' })
    head.push({
      type: 'error',
      section: 'text',
      message: typeof textMessage === 'string' ? textMessage : textMessage.message,
      muted: !textError || typeof textMessage !== 'string'
    })
    // A notice is a deterministic limit, so only a real failure offers a retry.
    if (textError && canSearchText) {
      head.push({ type: 'search-text' })
    }
  } else if (tail.length > 0 && textResult) {
    head.push({ type: 'section', section: 'text', count: formatTextMatchCount(textResult) })
  } else if (textResult?.truncated) {
    head.push({ type: 'section', section: 'text', count: '' })
    head.push({ type: 'refine', section: 'text' })
    if (canSearchText) {
      head.push({ type: 'search-text' })
    }
  } else if (textSettledEmpty) {
    head.push({ type: 'section', section: 'text', count: '' })
    head.push({ type: 'empty', section: 'text' })
  } else if (canSearchText) {
    head.push({ type: 'search-text' })
  }
  return createModel(head, tail)
}

function createModel(
  head: readonly CombinedSearchHeadRow[],
  tail: readonly SearchRow[]
): CombinedSearchRowModel {
  const headCount = head.length
  const count = headCount + tail.length
  const getRow = (index: number): CombinedSearchRow | undefined =>
    index < headCount ? head[index] : tail[index - headCount]
  // Built on first lookup, so a keystroke that never resolves a remembered key never pays for it.
  let indexByKey: Map<string, number> | null = null
  return {
    count,
    getRow,
    getKey: (index) => {
      const row = getRow(index)
      return row ? getCombinedSearchRowKey(row) : `missing:${index}`
    },
    indexOfKey: (key) => {
      if (indexByKey === null) {
        indexByKey = new Map()
        indexRowKeys(indexByKey, head, 0)
        indexRowKeys(indexByKey, tail, headCount)
      }
      return indexByKey.get(key) ?? -1
    }
  }
}

function indexRowKeys(
  indexByKey: Map<string, number>,
  rows: readonly CombinedSearchRow[],
  offset: number
): void {
  rows.forEach((row, index) => {
    const key = getCombinedSearchRowKey(row)
    // First occurrence wins, matching a top-down scan.
    if (!indexByKey.has(key)) {
      indexByKey.set(key, offset + index)
    }
  })
}

export function getCombinedSearchRowKey(row: CombinedSearchRow): string {
  switch (row.type) {
    case 'section':
      return `section:${row.section}`
    case 'name':
      return `name:${row.match.relativePath}`
    case 'folder':
      return `folder:${row.match.relativePath}`
    case 'show-all':
      return row.section ? `show-all:${row.section}` : 'show-all'
    case 'no-results':
      return 'no-results'
    case 'error':
      return `error:${row.section}`
    case 'refine':
      return `refine:${row.section}`
    case 'search-text':
      return SEARCH_TEXT_ROW_KEY
    case 'text-pending':
      return 'text-pending'
    case 'empty':
      return `empty:${row.section}`
    case 'file':
      return `file:${row.fileResult.filePath}`
    case 'match':
      return `match:${row.fileResult.filePath}:${row.match.line}:${row.match.column}:${row.matchIndex}`
  }
}

export function isSelectableCombinedSearchRow(row: CombinedSearchRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.type === 'name' ||
      row.type === 'folder' ||
      row.type === 'show-all' ||
      row.type === 'search-text' ||
      row.type === 'file' ||
      row.type === 'match')
  )
}

export function findSelectableCombinedSearchIndex(
  model: CombinedSearchRowModel,
  from: number,
  direction: 1 | -1,
  skipSearchText = false
): number {
  for (let index = from; index >= 0 && index < model.count; index += direction) {
    const row = model.getRow(index)
    if (isSelectableCombinedSearchRow(row) && !(skipSearchText && row?.type === 'search-text')) {
      return index
    }
  }
  return -1
}

function findFirstRowIndex(
  model: CombinedSearchRowModel,
  types: readonly CombinedSearchRow['type'][]
): number {
  for (let index = 0; index < model.count; index += 1) {
    const row = model.getRow(index)
    if (row && types.includes(row.type)) {
      return index
    }
  }
  return -1
}

/**
 * Resolves the highlighted row: the remembered key while it still exists, else the first result.
 * While names load, the fallback never lands on Search text, so Enter cannot pre-empt the top name.
 */
export function resolveActiveCombinedSearchIndex(
  model: CombinedSearchRowModel,
  activeKey: string | null,
  { namesLoading = false }: { namesLoading?: boolean } = {}
): number {
  if (activeKey === TEXT_FIRST_ACTIVE_KEY) {
    const firstText = findFirstRowIndex(model, ['file', 'match'])
    return firstText !== -1 ? firstText : findFirstRowIndex(model, ['name', 'folder'])
  }
  if (activeKey !== null) {
    const index = model.indexOfKey(activeKey)
    if (index !== -1) {
      return index
    }
  }
  return findSelectableCombinedSearchIndex(model, 0, 1, namesLoading)
}

/** Arrow keys stop at either end instead of wrapping, matching the tree. */
export function moveActiveCombinedSearchIndex(
  model: CombinedSearchRowModel,
  activeIndex: number,
  delta: 1 | -1
): number {
  if (activeIndex < 0) {
    return findSelectableCombinedSearchIndex(model, delta === 1 ? 0 : model.count - 1, delta)
  }
  const next = findSelectableCombinedSearchIndex(model, activeIndex + delta, delta)
  return next === -1 ? activeIndex : next
}
