import { useEffect, useState } from 'react'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getRuntimeGitIgnoredPaths } from '@/runtime/source-control/git/runtime-git-status-client'
import { getWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import {
  createFileExplorerWorktreeSnapshots,
  fileExplorerWorktreeSnapshotKey
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'

const EMPTY_IGNORED_PATHS: readonly string[] = []
export const FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS = 300

export type IgnoredPathResult = {
  activeWorktreeId: string
  paths: string[]
  worktreePath: string
}

const lastIgnoredPathResults = createFileExplorerWorktreeSnapshots<IgnoredPathResult>(
  (result) => result.paths.length
)

export function relativePathListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function getEffectiveFileExplorerIgnoredPaths({
  activeWorktreeId,
  canLoadIgnoredPaths,
  ignoredPathResult,
  worktreePath
}: {
  activeWorktreeId: string | null
  canLoadIgnoredPaths: boolean
  ignoredPathResult: IgnoredPathResult | null
  worktreePath: string | null
}): readonly string[] {
  if (!canLoadIgnoredPaths || !activeWorktreeId || !worktreePath) {
    return EMPTY_IGNORED_PATHS
  }
  // Same-host switches keep Files mounted, so fall back to this workspace's last answer until git replies.
  const result =
    ignoredPathResult?.activeWorktreeId === activeWorktreeId &&
    ignoredPathResult.worktreePath === worktreePath
      ? ignoredPathResult
      : lastIgnoredPathResults.peek(fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath))
  // Retain same-worktree answers while expanded-folder queries refresh to prevent ignored-row flashes.
  return result?.paths.length ? result.paths : EMPTY_IGNORED_PATHS
}

export function useFileExplorerIgnoredPaths({
  activeWorktreeId,
  canLoadIgnoredPaths,
  relativePaths,
  shouldDebounceIgnoredQuery,
  worktreePath
}: {
  activeWorktreeId: string | null
  canLoadIgnoredPaths: boolean
  relativePaths: readonly string[]
  shouldDebounceIgnoredQuery: boolean
  worktreePath: string | null
}): readonly string[] {
  const [ignoredPathResult, setIgnoredPathResult] = useState<IgnoredPathResult | null>(null)

  useEffect(() => {
    if (!canLoadIgnoredPaths || !activeWorktreeId || !worktreePath) {
      return
    }

    const controller = new AbortController()
    const show = (key: string, paths: string[]): void => {
      if (controller.signal.aborted) {
        return
      }
      const previous = lastIgnoredPathResults.peek(key)
      const result =
        previous && relativePathListsEqual(previous.paths, paths)
          ? previous
          : { activeWorktreeId, paths, worktreePath }
      lastIgnoredPathResults.keep(key, result)
      setIgnoredPathResult(result)
    }
    const refresh = (): void => {
      const connectionId = getConnectionId(activeWorktreeId) ?? undefined
      const target = getWorktreeGitOwnerTarget(activeWorktreeId)
      if (!target) {
        return
      }
      // The workspace can change hosts before React cleans up the old request.
      const key = fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath)
      void getRuntimeGitIgnoredPaths(
        {
          target,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId
        },
        [...relativePaths],
        controller.signal
      )
        .then((paths) => show(key, paths))
        .catch(() => show(key, []))
    }

    // Keep name filtering immediate. Once Git starts a batch it runs to completion.
    if (!shouldDebounceIgnoredQuery) {
      refresh()
      return () => controller.abort()
    }

    const timer = window.setTimeout(refresh, FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [
    activeWorktreeId,
    canLoadIgnoredPaths,
    relativePaths,
    shouldDebounceIgnoredQuery,
    worktreePath
  ])

  return getEffectiveFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths,
    ignoredPathResult,
    worktreePath
  })
}
