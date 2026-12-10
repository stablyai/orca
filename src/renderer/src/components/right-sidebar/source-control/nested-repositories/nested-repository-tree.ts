import { compareFileNames } from '../../../../../../shared/file-listing/file-name-sort'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type {
  SourceControlTreeArea,
  SourceControlTreeNode
} from '../../../../../../shared/source-control/listing/source-control-tree'

export type NestedRepositoryTreeNode = SourceControlTreeNode<GitStatusEntry, SourceControlTreeArea>

export const EMPTY_COLLAPSED_TREE_DIRS: ReadonlySet<string> = new Set()

/** Toggle one directory's collapse state for a repository without rebuilding the other sets. */
export function toggleCollapsedTreeDir(
  previous: Readonly<Record<string, ReadonlySet<string>>>,
  repositoryPath: string,
  key: string
): Record<string, ReadonlySet<string>> {
  const current = previous[repositoryPath] ?? EMPTY_COLLAPSED_TREE_DIRS
  const next = new Set(current)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  return { ...previous, [repositoryPath]: next }
}

type NestedRepositoryFileNode = Extract<NestedRepositoryTreeNode, { type: 'file' }>
type MutableDirectory = Extract<NestedRepositoryTreeNode, { type: 'directory' }> & {
  directoryChildren: Map<string, MutableDirectory>
  fileChildren: NestedRepositoryFileNode[]
}

function makeDirectory(
  repositoryPath: string,
  path: string,
  name: string,
  depth: number
): MutableDirectory {
  return {
    type: 'directory',
    key: `dir:${repositoryPath}::${path}`,
    name,
    path,
    // Mixed staged/unstaged folders use the unstaged area: folder discard must only touch worktree changes.
    area: 'unstaged',
    depth,
    fileCount: 0,
    children: [],
    directoryChildren: new Map(),
    fileChildren: []
  }
}

function finalizeChildren(directory: MutableDirectory): NestedRepositoryTreeNode[] {
  const children = [
    ...[...directory.directoryChildren.values()].map(finalizeDirectory),
    ...directory.fileChildren
  ]
  children.sort((left, right) => {
    if (left.type !== right.type) {
      return left.type === 'directory' ? -1 : 1
    }
    return compareFileNames(left.name, right.name)
  })
  return children
}

function finalizeDirectory(directory: MutableDirectory): NestedRepositoryTreeNode {
  const children = finalizeChildren(directory)
  const fileCount = children.reduce(
    (total, child) => total + (child.type === 'file' ? 1 : child.fileCount),
    0
  )
  return {
    type: 'directory',
    key: directory.key,
    name: directory.name,
    path: directory.path,
    area: directory.area,
    depth: directory.depth,
    fileCount,
    children
  }
}

/** Build one path tree for a nested repository, keeping each row's staging area instead of splitting sections. */
export function buildNestedRepositoryTree(
  repositoryPath: string,
  entries: readonly GitStatusEntry[]
): NestedRepositoryTreeNode[] {
  const root = makeDirectory(repositoryPath, '', '', -1)
  for (const entry of entries) {
    const normalizedPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '')
    const segments = normalizedPath.split('/').filter(Boolean)
    if (segments.length === 0) {
      continue
    }
    let parent = root
    let ancestorPath = ''
    for (let index = 0; index < segments.length - 1; index += 1) {
      const name = segments[index]
      ancestorPath = ancestorPath ? `${ancestorPath}/${name}` : name
      let directory = parent.directoryChildren.get(name)
      if (!directory) {
        directory = makeDirectory(repositoryPath, ancestorPath, name, index)
        parent.directoryChildren.set(name, directory)
      }
      parent = directory
    }
    const fileName = segments.at(-1)
    if (!fileName) {
      continue
    }
    parent.fileChildren.push({
      type: 'file',
      key: `file:${repositoryPath}::${entry.area}:${normalizedPath}`,
      name: fileName,
      path: normalizedPath,
      entry,
      area: entry.area,
      depth: segments.length - 1
    })
  }
  return finalizeChildren(root)
}
