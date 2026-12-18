import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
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
  const composedQuery = toComposedSearchQuery(query.trim())
  const found: string[] = []
  const visit = (relativePath: string): void => {
    const entries = getDirectoryCacheState(cache, relativePath)?.entries ?? []
    for (const entry of visibleDirectoryEntries(entries)) {
      if (found.length >= limit) {
        continue
      }
      const childPath = joinRelativePath(relativePath, entry.name)
      const path = entry.isDirectory ? `${childPath}/` : childPath
      if (includesComposedSearchText(entry.name.toLowerCase(), composedQuery) && !skip.has(path)) {
        found.push(path)
      }
      if (entry.isDirectory) {
        visit(childPath)
      }
    }
  }
  if (composedQuery.lower !== '') {
    visit('')
  }
  return found
}

/** A workspace search's paths as rows, each naming its folder; `dir/` paths are folders. */
export function searchResultRows(paths: readonly string[], cache?: DirectoryCache): TreeNode[] {
  return paths.flatMap((path) => {
    const isDirectory = path.endsWith('/')
    const relativePath = isDirectory ? path.slice(0, -1) : path
    const slash = relativePath.lastIndexOf('/')
    const name = relativePath.slice(slash + 1)
    if (!shouldIncludeMobileFileExplorerEntry({ name, isDirectory })) {
      return []
    }
    const folder = slash === -1 ? '' : relativePath.slice(0, slash)
    const cachedEntry = cache
      ? getDirectoryCacheState(cache, folder)?.entries.find((entry) => entry.name === name)
      : undefined
    return [
      {
        id: `${isDirectory ? 'dir' : 'file'}:${relativePath}`,
        name,
        relativePath,
        depth: 0,
        kind: isDirectory ? 'directory' : getMobileFileKind(relativePath),
        ...(cachedEntry?.isSymlink ? { isSymlink: true } : {}),
        folder
      }
    ]
  })
}

/** Content search answer as rows: each file as a result row, then its matched lines. */
export function contentSearchRows(
  files: readonly {
    relativePath: string
    matches: readonly Omit<ContentHitNode, 'id' | 'relativePath' | 'name' | 'depth' | 'kind'>[]
  }[]
): FileExplorerRow[] {
  return files.flatMap((file) => {
    const [fileRow] = searchResultRows([file.relativePath])
    if (!fileRow || file.matches.length === 0) {
      return []
    }
    const hits = file.matches.map((match): ContentHitNode => ({
      ...match,
      id: `hit:${file.relativePath}:${match.line}:${match.column}`,
      relativePath: file.relativePath,
      name: fileRow.name,
      depth: 0,
      kind: 'contentHit'
    }))
    return [{ ...fileRow, id: `hit-file:${file.relativePath}` }, ...hits]
  })
}
