import {
  createFileNameFilterMatcher,
  foldFinalSigma,
  lowerFileNameFilterText
} from '#shared/file-listing/file-name-filter-tokens'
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

// Extending ΟΣ to ΟΣΚ changes the lowercased prefix from ος to οσ.
export function continuesFileSearch(query: string, previous: string): boolean {
  if (query.startsWith(previous)) {
    return true
  }
  const next = foldFinalSigma(query.toLowerCase())
  const prior = foldFinalSigma(previous.toLowerCase())
  // A case-only path edit can change the first file. Don't keep the old order for it.
  return next.startsWith(prior) && (next !== prior || !/[\\/]/.test(query))
}

/**
 * Search listed names, optionally within a copied workspace-relative folder (folders returned as `dir/`).
 * The host's search sees no SSH workspace and none offline; what was opened still answers.
 */
export function listedPathMatches(
  cache: DirectoryCache,
  query: string,
  limit: number,
  /** Paths already shown, which take none of the limit. */
  skip: ReadonlySet<string>
): string[] {
  const trimmed = query.trim()
  const literal = matchListedSpelling(cache, trimmed, limit, skip)
  if (!trimmed.includes('\\') || literal.length >= limit) {
    return literal
  }
  // The host also reads Windows separators. A backslash can be part of a real POSIX name.
  const path = trimmed.replaceAll('\\', '/')
  const seen = new Set([...skip, ...literal])
  return [...literal, ...matchListedSpelling(cache, path, limit - literal.length, seen)]
}

function matchListedSpelling(
  cache: DirectoryCache,
  trimmed: string,
  limit: number,
  skip: ReadonlySet<string>
): string[] {
  const text = trimmed.replace(/^(?:\.\/)+/, '')
  if (!text || text.startsWith('/')) {
    return []
  }
  const parts = trimmed.includes('/') ? text.split('/') : null
  const matcher = createFileNameFilterMatcher([lowerFileNameFilterText(parts?.at(-1) ?? text)])
  const found: string[] = []
  const visit = (relativePath: string, depth = 0): void => {
    const entries = getDirectoryCacheState(cache, relativePath)?.entries
    if (!entries || found.length >= limit) {
      return
    }
    const visible = visibleDirectoryEntries(entries)
    if (parts) {
      // Visit the copied spelling before similar names can fill the result limit.
      const exact = visible.findIndex((entry) => entry.name === parts[depth])
      if (exact > 0) {
        visible.unshift(...visible.splice(exact, 1))
      }
    }
    const folder =
      parts && depth < parts.length - 1
        ? lowerFileNameFilterText(parts[depth]).normalize('NFC')
        : null
    for (const entry of visible) {
      if (found.length >= limit) {
        return
      }
      if (folder !== null) {
        if (entry.isDirectory && lowerFileNameFilterText(entry.name).normalize('NFC') === folder) {
          visit(joinRelativePath(relativePath, entry.name), depth + 1)
        }
        continue
      }
      const matches = matcher.matches(lowerFileNameFilterText(entry.name))
      if (!matches && !entry.isDirectory) {
        continue
      }
      const childPath = joinRelativePath(relativePath, entry.name)
      const path = entry.isDirectory ? `${childPath}/` : childPath
      if (matches && !skip.has(path)) {
        found.push(path)
      }
      if (!parts && entry.isDirectory) {
        visit(childPath)
      }
    }
  }
  visit('')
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
