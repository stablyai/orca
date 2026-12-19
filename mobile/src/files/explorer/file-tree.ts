import { MEDIA_FILE_MIME_TYPES } from '../../../../src/shared/file-preview/media-mime-types'
import { OFFICE_DOCUMENT_MIME_TYPES } from '../media/mobile-file-media'
import { compareFileNames } from '../../../../src/shared/file-listing/file-name-sort'
import type { UploadNode } from './mobile-file-explorer-upload-rows'

export type MobileDirEntry = {
  name: string
  isDirectory: boolean
  isSymlink?: boolean
}

export type MobileFileKind = 'text' | 'binary'

export type TreeNode = {
  id: string
  name: string
  relativePath: string
  depth: number
  kind: 'directory' | MobileFileKind
  isSymlink?: boolean
  /** A folder too big for one page shows how many entries it has. */
  entryCount?: number
  /** A search result names the folder it is in; tree rows show that by indent. */
  folder?: string
  /** Folders folded into this row, outermost first; actions target the last one. */
  folderChain?: readonly string[]
}

export type ToggleDirectory = (relativePath: string, folderChain?: readonly string[]) => void

export type DirectoryState = {
  entries: MobileDirEntry[]
  loading?: boolean
  error?: string
  /** The folder's size as the host last listed it. */
  total?: number
  /** The host has entries after the last one here. */
  hasMore?: boolean
}

export type DirectoryCache = Record<string, DirectoryState | undefined>

export type InlineStatusNode = {
  id: string
  relativePath: string
  depth: number
  kind: 'loading' | 'error'
  message?: string
}

/** Ends a part-loaded folder with "Show more". */
export type FolderPagingNode = {
  id: string
  relativePath: string
  depth: number
  kind: 'more'
  loaded: number
  total: number
}

/** A titled break in the search results, e.g. hits inside files under the name matches. */
export type SectionNode = { id: string; relativePath: string; depth: 0; kind: 'section' }

/** One line inside a file that the content search matched; opens the file at that line. */
export type ContentHitNode = {
  id: string
  relativePath: string
  name: string
  depth: 0
  kind: 'contentHit'
  line: number
  column: number
  matchLength: number
  lineContent: string
  displayColumn?: number
  displayMatchLength?: number
}

export type FileExplorerRow =
  | TreeNode
  | InlineStatusNode
  | FolderPagingNode
  | SectionNode
  | ContentHitNode
  | UploadNode

/** Rows per "Show more"; a folder bigger than this shows its entry count. */
export const DIRECTORY_PAGE_SIZE = 500

const DESKTOP_EXCLUDED_NAMES = new Set(['.git', 'node_modules'])
const BINARY_EXTENSIONS = new Set([
  ...Object.keys(MEDIA_FILE_MIME_TYPES),
  ...Object.keys(OFFICE_DOCUMENT_MIME_TYPES),
  '.avif',
  '.bmp',
  '.gif',
  '.heic',
  '.ico',
  '.jpeg',
  '.jpg',
  '.mov',
  '.mp3',
  '.mp4',
  '.pdf',
  '.png',
  '.webp',
  '.zip'
])

export function flattenDirectoryCache(
  cache: DirectoryCache,
  expanded: ReadonlySet<string>,
  compactFolders: boolean
): FileExplorerRow[] {
  const rows: FileExplorerRow[] = []
  visitDirectory('', 0, cache, expanded, compactFolders, rows)
  return rows
}

// One new listing can reveal several already-cached levels, including a freshly enabled preference.
export function nextCompactFolderPaths(
  rows: readonly FileExplorerRow[],
  expanded: ReadonlySet<string>
): string[] {
  const next: string[] = []
  for (const row of rows) {
    if (row.kind === 'directory' && row.folderChain && expanded.has(row.folderChain[0])) {
      for (const path of row.folderChain) {
        if (!expanded.has(path)) {
          next.push(path)
        }
      }
    }
  }
  return next
}

export function visibleDirectoryEntries(entries: readonly MobileDirEntry[]): MobileDirEntry[] {
  return entries.filter(shouldIncludeMobileFileExplorerEntry).sort(compareDirectoryEntries)
}

function visitDirectory(
  relativePath: string,
  depth: number,
  cache: DirectoryCache,
  expanded: ReadonlySet<string>,
  compactFolders: boolean,
  rows: FileExplorerRow[]
): void {
  const state = getDirectoryCacheState(cache, relativePath)
  for (const entry of visibleDirectoryEntries(state?.entries ?? [])) {
    const childPath = joinRelativePath(relativePath, entry.name)
    const chain =
      compactFolders && entry.isDirectory && !entry.isSymlink
        ? compactFolderChain(cache, childPath)
        : undefined
    const tail = chain?.at(-1) ?? childPath
    const node = toTreeNode(entry, tail, depth, cache)
    if (chain) {
      node.id = `dir:${childPath}`
      node.name = tail.slice(tail.lastIndexOf('/') + 1)
      node.folderChain = chain
    }
    rows.push(node)
    if (!entry.isDirectory || !expanded.has(childPath)) {
      continue
    }
    const childState = getDirectoryCacheState(cache, tail)
    if (childState?.loading || (chain && !childState)) {
      rows.push({
        id: `loading:${tail}`,
        relativePath: tail,
        depth: depth + 1,
        kind: 'loading'
      })
    } else if (childState?.error) {
      rows.push({
        id: `error:${tail}`,
        relativePath: tail,
        depth: depth + 1,
        kind: 'error',
        message: childState.error
      })
    } else {
      visitDirectory(tail, depth + 1, cache, expanded, compactFolders, rows)
    }
  }
  const paging = folderPagingNode(relativePath, depth, state)
  if (paging) {
    rows.push(paging)
  }
}

function compactFolderChain(cache: DirectoryCache, firstPath: string): string[] | undefined {
  let chain: string[] | undefined
  let path = firstPath
  for (;;) {
    const state = getDirectoryCacheState(cache, path)
    if (
      !state ||
      state.loading ||
      state.error ||
      state.hasMore ||
      (state.total !== undefined && state.total > state.entries.length)
    ) {
      return chain
    }
    let only: MobileDirEntry | undefined
    for (const entry of state.entries) {
      if (!shouldIncludeMobileFileExplorerEntry(entry)) {
        continue
      }
      // A symlink needs an explicit tap to resolve its target and may point back into this tree.
      if (only || !entry.isDirectory || entry.isSymlink) {
        return chain
      }
      only = entry
    }
    if (!only) {
      return chain
    }
    path = joinRelativePath(path, only.name)
    chain ??= [firstPath]
    chain.push(path)
  }
}

function folderPagingNode(
  relativePath: string,
  depth: number,
  state: DirectoryState | undefined
): FolderPagingNode | null {
  if (!state?.hasMore) {
    return null
  }
  const loaded = state.entries.length
  return {
    id: `more:${relativePath}`,
    relativePath,
    depth,
    kind: 'more',
    loaded,
    // A folder that changed between pages can report a total at or below what is shown.
    total: Math.max(state.total ?? 0, loaded + 1)
  }
}

function toTreeNode(
  entry: MobileDirEntry,
  relativePath: string,
  depth: number,
  cache: DirectoryCache
): TreeNode {
  const { name, isDirectory, isSymlink } = entry
  const id = `${isDirectory ? 'dir' : 'file'}:${relativePath}`
  if (!isDirectory) {
    return { id, name, relativePath, depth, kind: getMobileFileKind(name), isSymlink }
  }
  const total = getDirectoryCacheState(cache, relativePath)?.total
  return {
    id,
    name,
    relativePath,
    depth,
    kind: 'directory',
    isSymlink,
    ...(total !== undefined && total > DIRECTORY_PAGE_SIZE ? { entryCount: total } : {})
  }
}

function compareDirectoryEntries(a: MobileDirEntry, b: MobileDirEntry): number {
  if (a.isDirectory !== b.isDirectory) {
    return a.isDirectory ? -1 : 1
  }
  return compareFileNames(a.name, b.name)
}

export function shouldIncludeMobileFileExplorerEntry(entry: MobileDirEntry): boolean {
  return !DESKTOP_EXCLUDED_NAMES.has(entry.name)
}

export function getDirectoryCacheState(
  cache: DirectoryCache,
  relativePath: string
): DirectoryState | undefined {
  // Inherited keys such as constructor must not masquerade as cached directories.
  return Object.hasOwn(cache, relativePath) ? cache[relativePath] : undefined
}

export function joinRelativePath(parentPath: string, name: string): string {
  return parentPath ? `${parentPath}/${name}` : name
}

export function getMobileFileKind(relativePath: string): MobileFileKind {
  const dotIndex = relativePath.lastIndexOf('.')
  if (dotIndex <= relativePath.lastIndexOf('/') + 1) {
    return 'text'
  }
  return BINARY_EXTENSIONS.has(relativePath.slice(dotIndex).toLowerCase()) ? 'binary' : 'text'
}

export function isMarkdownPath(relativePath: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(relativePath)
}
