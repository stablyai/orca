import { dirname } from '@/lib/path'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { fileExplorerRevealDirToReadOn } from '../tree/file-explorer-dir-pages'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'

type RevealLanding =
  | { step: 'wait' }
  | { step: 'give-up' }
  | { step: 'read-on'; dirPath: string }
  | { step: 'land'; parentDirPath: string }

/** What a pending reveal can do with the folders read so far. */
export function decideRevealLanding({
  target: { targetPath, ancestorDirs },
  hasInlineAction,
  rootPath,
  canReadOn,
  expanded,
  dirCache,
  loadingDirPaths,
  rootCache,
  rowProjection
}: {
  target: { targetPath: string; ancestorDirs: string[] }
  hasInlineAction: boolean
  rootPath: string
  canReadOn: boolean
  expanded: ReadonlySet<string>
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  rootCache: DirCache | undefined
  rowProjection: FileExplorerRowProjection
}): RevealLanding {
  const parentDirPath = ancestorDirs.at(-1) ?? rootPath
  const parentDirCache = dirCache[parentDirPath]
  const missingExpandedAncestor = ancestorDirs.find((dirPath) => !expanded.has(dirPath))
  const missingAncestor = ancestorDirs.find((dirPath) => !rowProjection.hasPath(dirPath))
  const rootStillLoading = !rootCache || loadingDirPaths.has(rootPath)
  const parentDirStillLoading =
    parentDirPath === rootPath
      ? rootStillLoading
      : !parentDirCache || loadingDirPaths.has(parentDirPath)

  if (
    !rootStillLoading &&
    (rootCache?.error ||
      parentDirCache?.error ||
      ancestorDirs.some((path) => dirCache[path]?.error))
  ) {
    return { step: 'give-up' }
  }
  const readOn = canReadOn
    ? fileExplorerRevealDirToReadOn(dirCache, rowProjection, [...ancestorDirs, targetPath])
    : null
  if (readOn !== null) {
    return loadingDirPaths.has(readOn) ? { step: 'wait' } : { step: 'read-on', dirPath: readOn }
  }
  if (hasInlineAction && missingAncestor && !missingExpandedAncestor) {
    const parent = dirname(missingAncestor)
    if (dirCache[parent] && !loadingDirPaths.has(parent)) {
      return { step: 'give-up' }
    }
  }
  return rootStillLoading || missingExpandedAncestor || missingAncestor || parentDirStillLoading
    ? { step: 'wait' }
    : { step: 'land', parentDirPath }
}
