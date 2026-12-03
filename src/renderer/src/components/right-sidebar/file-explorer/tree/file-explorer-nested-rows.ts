import { basename } from '@/lib/path'
import {
  groupNestedFiles,
  type FileNestingConfig
} from '../../../../../../shared/file-listing/file-nesting'
import type { TreeNode } from './file-explorer-types'

export type FileExplorerNesting = FileNestingConfig & {
  caseInsensitive: boolean
  toggledPaths: ReadonlySet<string> | undefined
}

/** Reorders one folder's visible rows so nested files follow their parent, one level deeper. */
export function nestFileExplorerRows(
  rows: TreeNode[],
  dirPath: string,
  nesting: FileExplorerNesting
): { rows: TreeNode[]; collapsedNestParents: Map<string, string> } {
  const files = new Map(
    rows.filter((row) => !row.isDirectory && !row.isSymlink).map((row) => [row.name, row])
  )
  const nests = groupNestedFiles([...files.keys()], basename(dirPath), nesting.patterns, {
    caseInsensitive: nesting.caseInsensitive
  })
  const collapsedNestParents = new Map<string, string>()
  if (nests.size === 0) {
    return { rows, collapsedNestParents }
  }
  const nestedNames = new Set([...nests.values()].flat())
  const result: TreeNode[] = []
  for (const row of rows) {
    if (files.has(row.name) && nestedNames.has(row.name)) {
      continue
    }
    const childNames = files.has(row.name) ? nests.get(row.name) : undefined
    if (!childNames) {
      result.push(row)
      continue
    }
    const expanded = nesting.expand !== (nesting.toggledPaths?.has(row.path) ?? false)
    result.push({ ...row, nest: { role: 'parent', expanded } })
    for (const name of childNames) {
      const child = files.get(name)!
      if (expanded) {
        result.push({
          ...child,
          depth: row.depth + 1,
          nest: { role: 'child', parentPath: row.path }
        })
      } else {
        collapsedNestParents.set(child.path, row.path)
      }
    }
  }
  return { rows: result, collapsedNestParents }
}
