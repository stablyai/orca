import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import type { Worktree } from '#shared/worktree/types'

export function normalizeMarkdownPreviewAbsolutePath(absolutePath: string): string {
  // Why: a backslash is a file-name character on POSIX, so only Windows-spelled paths split on it.
  return isWindowsAbsolutePathLike(absolutePath) ? absolutePath.replaceAll('\\', '/') : absolutePath
}

export function findWorktreeForMarkdownPreviewPath(
  worktreesByRepo: Record<string, Worktree[]>,
  absolutePath: string,
  acceptsWorktree: (worktree: Worktree) => boolean = () => true
): Worktree | null {
  let bestMatch: Worktree | null = null
  let bestMatchLength = -1

  for (const worktrees of Object.values(worktreesByRepo)) {
    for (const worktree of worktrees) {
      if (
        acceptsWorktree(worktree) &&
        relativePathInsideRoot(worktree.path, absolutePath) !== null
      ) {
        const normalizedWorktreePathLength = normalizeMarkdownPreviewAbsolutePath(
          worktree.path
        ).length
        if (normalizedWorktreePathLength > bestMatchLength) {
          bestMatch = worktree
          bestMatchLength = normalizedWorktreePathLength
        }
      }
    }
  }

  return bestMatch
}

export function findMarkdownPreviewTargetWorktree(
  worktreesByRepo: Record<string, Worktree[]>,
  absolutePath: string,
  sourceWorktree: Worktree | null,
  sourceOwner: HttpLinkSourceOwner
): Worktree | null {
  if (sourceWorktree && relativePathInsideRoot(sourceWorktree.path, absolutePath) !== null) {
    return sourceWorktree
  }
  return findWorktreeForMarkdownPreviewPath(worktreesByRepo, absolutePath, (worktree) => {
    const connectionId = getConnectionIdForFile(worktree.id, absolutePath)
    if (sourceOwner.kind === 'local') {
      return connectionId === null
    }
    if (sourceOwner.kind === 'ssh') {
      return connectionId === sourceOwner.connectionId
    }
    return false
  })
}
