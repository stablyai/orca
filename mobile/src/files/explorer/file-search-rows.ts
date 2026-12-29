import {
  createFileNameFilterMatcher,
  foldFinalSigma,
  lowerFileNameFilterText
} from '../../../../src/shared/file-listing/file-name-filter-tokens'
import {
  getDirectoryCacheState,
  getMobileFileKind,
  joinRelativePath,
  shouldIncludeMobileFileExplorerEntry,
  visibleDirectoryEntries,
  type ContentHitNode,
  type DirectoryCache,
  type FileExplorerRow,
  type TreeNode
} from './file-tree'

const lowercase = (text: string): string => text.toLowerCase()

// Only a query containing sigma needs to replace final sigma in each candidate.
export function fileSearchCaseFold(query: string): (text: string) => string {
  return /[Σσς]/.test(query) ? lowerFileNameFilterText : lowercase
}

// Extending ΟΣ to ΟΣΚ changes the lowercased prefix from ος to οσ.
export function continuesFileSearch(query: string, previous: string): boolean {
  return query.startsWith(previous) || foldFinalSigma(query).startsWith(foldFinalSigma(previous))
}

/**
 * Paths in folders already listed whose name contains `query`, as the search reports them (folders as `dir/`).
 * The host's search sees no SSH workspace and none offline; what was opened still answers.
 */
export function listedPathMatches(
  cache: DirectoryCache,
  query: string,
  limit: number,
  /** Paths already shown, which take none of the limit. */
  skip: ReadonlySet<string>
): string[] {
  const fold = fileSearchCaseFold(query)
  const needle = fold(query.trim())
  const matcher = createFileNameFilterMatcher([needle])
  const found: string[] = []
  const visit = (relativePath: string): void => {
    const entries = getDirectoryCacheState(cache, relativePath)?.entries
    if (!entries || found.length >= limit) {
      return
    }
    for (const entry of visibleDirectoryEntries(entries)) {
      if (found.length >= limit) {
        return
      }
      const matches = matcher.matches(fold(entry.name))
      if (!matches && !entry.isDirectory) {
        continue
      }
      const childPath = joinRelativePath(relativePath, entry.name)
      const path = entry.isDirectory ? `${childPath}/` : childPath
      if (matches && !skip.has(path)) {
        found.push(path)
      }
      if (entry.isDirectory) {
        visit(childPath)
      }
    }
  }
  if (needle !== '') {
    visit('')
  }
  return found
}

function searchResultRow(path: string, cache?: DirectoryCache): TreeNode | undefined {
  const isDirectory = path.endsWith('/')
  const relativePath = isDirectory ? path.slice(0, -1) : path
  const slash = relativePath.lastIndexOf('/')
  const name = relativePath.slice(slash + 1)
  if (!shouldIncludeMobileFileExplorerEntry({ name, isDirectory })) {
    return undefined
  }
  const folder = slash === -1 ? '' : relativePath.slice(0, slash)
  const cachedEntry = cache
    ? getDirectoryCacheState(cache, folder)?.entries.find((entry) => entry.name === name)
    : undefined
  const id = `${isDirectory ? 'dir' : 'file'}:${relativePath}`
  const kind = isDirectory ? 'directory' : getMobileFileKind(name)
  return cachedEntry?.isSymlink
    ? { id, name, relativePath, depth: 0, kind, isSymlink: true, folder }
    : { id, name, relativePath, depth: 0, kind, folder }
}

/** A workspace search's paths as rows, each naming its folder; `dir/` paths are folders. */
export function searchResultRows(paths: readonly string[], cache?: DirectoryCache): TreeNode[] {
  const rows: TreeNode[] = []
  for (const path of paths) {
    const row = searchResultRow(path, cache)
    if (row) {
      rows.push(row)
    }
  }
  return rows
}

/** Content search answer as rows: each file as a result row, then its matched lines. */
export function contentSearchRows(
  files: readonly {
    relativePath: string
    matches: readonly Omit<ContentHitNode, 'id' | 'relativePath' | 'name' | 'depth' | 'kind'>[]
  }[]
): FileExplorerRow[] {
  const rows: FileExplorerRow[] = []
  for (const file of files) {
    if (file.matches.length === 0) {
      continue
    }
    const fileRow = searchResultRow(file.relativePath)
    if (!fileRow) {
      continue
    }
    fileRow.id = `hit-file:${file.relativePath}`
    rows.push(fileRow)
    for (const match of file.matches) {
      rows.push({
        ...match,
        id: `hit:${file.relativePath}:${match.line}:${match.column}`,
        relativePath: file.relativePath,
        name: fileRow.name,
        depth: 0,
        kind: 'contentHit'
      })
    }
  }
  return rows
}
