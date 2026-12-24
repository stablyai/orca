import type { TreeNode } from './file-explorer-types'

export type VisibleExplorerRow = TreeNode & { segments?: readonly TreeNode[] }

export type FileExplorerRowProjection = {
  getCompactedLevels: (directory: string) => number
  getVisibleCount: () => number
  getVisibleSlice: (startIndex: number, endIndex: number) => TreeNode[]
  getRowAtIndex: (index: number) => VisibleExplorerRow | null
  getRowByPath: (path: string) => TreeNode | null
  getIndexByPath: (path: string) => number | null
  hasPath: (path: string) => boolean
  /** The path a row is listed under: exact first, then, when folding, its NFC-equal spelling. */
  resolveListedPath: (path: string, options: { foldUnicode: boolean }) => string | null
  getOrderedPaths: () => string[]
  getRowsByPaths: (paths: Set<string>) => TreeNode[]
  countVisiblePaths: (paths: Set<string>) => number
  getCreateIndex: (parentPath: string, displayRootPath: string | null) => number
  getParentIndex: (index: number) => number | null
  getFirstChildIndex: (index: number) => number | null
}

export function createFileExplorerRowProjection(
  visibleFlatRows: TreeNode[]
): FileExplorerRowProjection {
  const rowsByPath = new Map<string, TreeNode>()

  for (const row of visibleFlatRows) {
    rowsByPath.set(row.path, row)
  }

  return createFileExplorerRowProjectionFromParts(visibleFlatRows, rowsByPath)
}

export function createFileExplorerRowProjectionFromParts(
  visibleFlatRows: VisibleExplorerRow[],
  rowsByPath: ReadonlyMap<string, TreeNode>,
  compactedLevels?: ReadonlyMap<string, number>
): FileExplorerRowProjection {
  let indexByPath: Map<string, number> | null = null
  const getIndexByPathMap = (): Map<string, number> => {
    if (indexByPath !== null) {
      return indexByPath
    }

    // Defer path-to-index construction until reveal/create/selection; normal refresh needs only path lookup.
    const nextIndexByPath = new Map<string, number>()
    for (let index = 0; index < visibleFlatRows.length; index += 1) {
      const row = visibleFlatRows[index]
      if (row.segments) {
        for (const segment of row.segments) {
          nextIndexByPath.set(segment.path, index)
        }
      } else {
        nextIndexByPath.set(row.path, index)
      }
    }
    indexByPath = nextIndexByPath
    return nextIndexByPath
  }

  let pathsByFoldedPath: Map<string, string> | null = null
  const resolveListedPath = (path: string, { foldUnicode }: { foldUnicode: boolean }) => {
    if (rowsByPath.has(path)) {
      return path
    }
    if (!foldUnicode) {
      return null
    }
    if (pathsByFoldedPath === null) {
      pathsByFoldedPath = new Map()
      for (const listed of rowsByPath.keys()) {
        const folded = listed.normalize('NFC')
        if (!pathsByFoldedPath.has(folded)) {
          pathsByFoldedPath.set(folded, listed)
        }
      }
    }
    return pathsByFoldedPath.get(path.normalize('NFC')) ?? null
  }

  const getRowAtIndex = (index: number): VisibleExplorerRow | null => visibleFlatRows[index] ?? null
  const getRowByPath = (path: string): TreeNode | null => rowsByPath.get(path) ?? null
  const getIndexByPath = (path: string): number | null => getIndexByPathMap().get(path) ?? null

  return {
    getCompactedLevels: (directory) => compactedLevels?.get(directory) ?? 0,
    getVisibleCount: () => visibleFlatRows.length,
    getVisibleSlice: (startIndex, endIndex) => visibleFlatRows.slice(startIndex, endIndex + 1),
    getRowAtIndex,
    getRowByPath,
    getIndexByPath,
    hasPath: (path) => rowsByPath.has(path),
    resolveListedPath,
    getOrderedPaths: () => [...getIndexByPathMap().keys()],
    getRowsByPaths: (paths) =>
      getRowsByPathsInProjectionOrder(rowsByPath, getIndexByPathMap, paths),
    countVisiblePaths: (paths) => countVisiblePaths(rowsByPath, paths),
    // Keep the input beside its parent even when splitting a long expanded path.
    getCreateIndex: (parentPath, displayRootPath) =>
      parentPath === displayRootPath
        ? visibleFlatRows.length
        : (getIndexByPath(parentPath) ?? -1) + 1,
    getParentIndex: (index) => getParentIndex(visibleFlatRows, index),
    getFirstChildIndex: (index) => getFirstChildIndex(visibleFlatRows, index)
  }
}

function getParentIndex(
  visibleFlatRows: readonly VisibleExplorerRow[],
  index: number
): number | null {
  const current = visibleFlatRows[index]
  if (!current) {
    return null
  }
  const depth = current.segments?.[0].depth ?? current.depth
  if (depth <= 0) {
    return null
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    const node = visibleFlatRows[i]
    if (node && node.depth < depth) {
      return i
    }
  }
  return null
}

function getFirstChildIndex(visibleFlatRows: readonly TreeNode[], index: number): number | null {
  const current = visibleFlatRows[index]
  if (!current || !current.isDirectory) {
    return null
  }
  const next = visibleFlatRows[index + 1]
  if (next && next.depth > current.depth) {
    return index + 1
  }
  return null
}

function getRowsByPathsInProjectionOrder(
  rowsByPath: ReadonlyMap<string, TreeNode>,
  getIndexByPathMap: () => ReadonlyMap<string, number>,
  paths: Set<string>
): TreeNode[] {
  if (paths.size === 0) {
    return []
  }
  if (paths.size === 1) {
    const path = paths.values().next().value
    const row = path ? rowsByPath.get(path) : null
    return row ? [row] : []
  }

  const selected: TreeNode[] = []
  const indexByPath = getIndexByPathMap()
  for (const path of paths) {
    const row = rowsByPath.get(path)
    if (row) {
      selected.push(row)
    }
  }
  return selected.sort(
    (a, b) => indexByPath.get(a.path)! - indexByPath.get(b.path)! || a.depth - b.depth
  )
}

function countVisiblePaths(rowsByPath: ReadonlyMap<string, TreeNode>, paths: Set<string>): number {
  if (paths.size <= 1) {
    return paths.size
  }

  let count = 0
  for (const path of paths) {
    if (rowsByPath.has(path)) {
      count += 1
    }
  }
  return count
}
