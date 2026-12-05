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
  /** Folders folded into this row, outermost first; `relativePath` is the last one. */
  folderChain?: readonly string[]
}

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

/** Whether every folder above `relativePath` is open, so its own read is on screen. */
export function isDirectoryPathShown(relativePath: string, expanded: ReadonlySet<string>): boolean {
  const segments = relativePath.split('/')
  return segments.every(
    (_, index) => index === 0 || expanded.has(segments.slice(0, index).join('/'))
  )
}

/** Folders that continue an open folder's chain and still need opening. */
export function nextCompactFolderPaths(
  cache: DirectoryCache,
  expanded: ReadonlySet<string>
): string[] {
  const next: string[] = []
  for (const relativePath of expanded) {
    if (!isDirectoryPathShown(relativePath, expanded)) {
      continue
    }
    const child = onlyVisibleChildDirectory(cache, relativePath)
    if (child !== null && !expanded.has(child)) {
      next.push(child)
    }
  }
  return next
}

/** The folder's own entries as the explorer shows them: desktop-hidden names dropped, folders first. */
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
  const visibleEntries = visibleDirectoryEntries(state?.entries ?? [])

  for (const entry of visibleEntries) {
    const childPath = joinRelativePath(relativePath, entry.name)
    if (!entry.isDirectory) {
      rows.push(toTreeNode(entry, childPath, depth, cache))
      continue
    }
    const chain = compactFolders ? compactFolderChain(cache, childPath) : [childPath]
    const tailPath = chain[chain.length - 1]
    rows.push(
      chain.length === 1
        ? toTreeNode(entry, childPath, depth, cache)
        : compactTreeNode(entry, chain, depth, cache)
    )
    if (!expanded.has(childPath)) {
      continue
    }
    const tailState = getDirectoryCacheState(cache, tailPath)
    if (tailState?.loading) {
      rows.push({
        id: `loading:${tailPath}`,
        relativePath: tailPath,
        depth: depth + 1,
        kind: 'loading'
      })
    } else if (tailState?.error) {
      rows.push({
        id: `error:${tailPath}`,
        relativePath: tailPath,
        depth: depth + 1,
        kind: 'error',
        message: tailState.error
      })
    } else if (chain.length > 1 && (tailState === undefined || !expanded.has(tailPath))) {
      rows.push({
        id: `loading:${tailPath}`,
        relativePath: tailPath,
        depth: depth + 1,
        kind: 'loading'
      })
    } else {
      visitDirectory(tailPath, depth + 1, cache, expanded, compactFolders, rows)
    }
  }
  const paging = folderPagingNode(relativePath, depth, state)
  if (paging) {
    rows.push(paging)
  }
}

/** The child folder when a folder's only visible entry is a folder. */
function onlyVisibleChildDirectory(cache: DirectoryCache, relativePath: string): string | null {
  const state = getDirectoryCacheState(cache, relativePath)
  if (!state || state.loading || state.hasMore) {
    return null
  }
  const visibleEntries = visibleDirectoryEntries(state.entries)
  const only = visibleEntries.length === 1 ? visibleEntries[0] : undefined
  // Why: a symlink can point back into the tree, and auto-opening would follow it forever.
  return only !== undefined && only.isDirectory && !only.isSymlink
    ? joinRelativePath(relativePath, only.name)
    : null
}

function compactFolderChain(cache: DirectoryCache, firstPath: string): string[] {
  const chain = [firstPath]
  for (;;) {
    const child = onlyVisibleChildDirectory(cache, chain[chain.length - 1])
    if (child === null) {
      return chain
    }
    chain.push(child)
  }
}

function compactTreeNode(
  entry: MobileDirEntry,
  chain: readonly string[],
  depth: number,
  cache: DirectoryCache
): TreeNode {
  const relativePath = chain[chain.length - 1]
  return {
    ...toTreeNode(entry, relativePath, depth, cache),
    id: `dir:${chain[0]}`,
    name: relativePath.slice(relativePath.lastIndexOf('/') + 1),
    folderChain: chain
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
  const total = entry.isDirectory ? getDirectoryCacheState(cache, relativePath)?.total : undefined
  return {
    id: `${entry.isDirectory ? 'dir' : 'file'}:${relativePath}`,
    name: entry.name,
    relativePath,
    depth,
    kind: entry.isDirectory ? 'directory' : getMobileFileKind(relativePath),
    isSymlink: entry.isSymlink,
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
  const basename = relativePath.split('/').pop() ?? relativePath
  const dotIndex = basename.lastIndexOf('.')
  if (dotIndex <= 0) {
    return 'text'
  }
  return BINARY_EXTENSIONS.has(basename.slice(dotIndex).toLowerCase()) ? 'binary' : 'text'
}

export function isMarkdownPath(relativePath: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(relativePath)
}
