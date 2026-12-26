import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import {
  isCaseInsensitiveRuntimeRoot,
  normalizeRelativePath
} from '#shared/file-access/cross-platform-path'
import {
  compileGlobSegment,
  compilePathSegments,
  globSegmentMatches,
  pathSegmentsMatch,
  toWildmatchBytes,
  type GlobSegment
} from '#shared/file-listing/gitignore-glob'

/** Compile once per workspace/settings change. Name-only rules need no path splitting per row. */
export function createFileExplorerExclusionMatcher(
  patterns: string,
  root: string | null
): ((row: TreeNode) => boolean) | undefined {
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
