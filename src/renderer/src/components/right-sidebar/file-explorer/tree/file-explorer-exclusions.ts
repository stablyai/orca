import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import {
  isCaseInsensitiveRuntimeRoot,
  normalizeRelativePath,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import {
  compileGlobSegment,
  compilePathSegments,
  globSegmentMatches,
  pathSegmentsMatch,
  toWildmatchBytes,
  type GlobSegment
} from '#shared/file-listing/gitignore-glob'

export type FileExplorerExclusionMatcher = (row: Pick<TreeNode, 'name' | 'relativePath'>) => boolean

/** A scoped root or search result can skip ancestors that full-tree traversal would have hidden. */
export function isFileExplorerPathExcluded(
  path: string,
  root: string,
  isExcluded: FileExplorerExclusionMatcher | undefined
): boolean {
  if (!isExcluded || path === root) {
    return false
  }
  const relative = relativePathInsideRoot(root, path)
  if (!relative) {
    return false
  }
  let relativePath = ''
  for (const name of relative.split('/')) {
    relativePath = relativePath ? `${relativePath}/${name}` : name
    if (isExcluded({ name, relativePath })) {
      return true
    }
  }
  return false
}

/** Compile once per workspace/settings change. Name-only rules need no path splitting per row. */
export function createFileExplorerExclusionMatcher(
  patterns: string,
  root: string | null
): FileExplorerExclusionMatcher | undefined {
  if (!root || !patterns.trim()) {
    return undefined
  }
  const foldCase = isCaseInsensitiveRuntimeRoot(root)
  const encode = (text: string): string => toWildmatchBytes(foldCase ? text.toLowerCase() : text)
  const names: GlobSegment[] = []
  const paths: { segments: GlobSegment[]; memoize: boolean }[] = []
  for (const line of patterns.split('\n')) {
    const pattern = encode(line.trim())
    if (!pattern) {
      continue
    }
    const name = pattern.replace(/^\*\*\//, '')
    if (!name.includes('/')) {
      names.push(compileGlobSegment(name))
      continue
    }
    const segments = compilePathSegments(pattern.replace(/^\.?\//, ''))
    paths.push({ segments, memoize: segments.filter((segment) => segment === '**').length > 1 })
  }

  return (row) => {
    if (names.length) {
      const name = encode(row.name)
      if (names.some((segment) => globSegmentMatches(segment, name))) {
        return true
      }
    }
    if (!paths.length) {
      return false
    }
    const parts = encode(normalizeRelativePath(row.relativePath, root)).split('/')
    return paths.some(({ segments, memoize }) => pathSegmentsMatch(segments, parts, memoize))
  }
}
