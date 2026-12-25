import { useEffect, useState } from 'react'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getRuntimeGitIgnoredPaths } from '@/runtime/source-control/git/runtime-git-status-client'
import { getWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import {
  createFileExplorerWorktreeSnapshots,
  fileExplorerWorktreeSnapshotKey
} from './file-explorer-worktree-snapshots'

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

type IgnoredPathRequest = {
  context: Parameters<typeof getRuntimeGitIgnoredPaths>[0]
  paths: readonly string[]
  show: (paths: string[]) => void
}

type IgnoredPathQueue = {
  pending: Set<IgnoredPathRequest>
  running?: {
    controller: AbortController
    paths: ReadonlySet<string>
    requests: Set<IgnoredPathRequest>
  }
}

const ignoredPathQueues = new Map<string, IgnoredPathQueue>()

async function drainIgnoredPathQueue(key: string, queue: IgnoredPathQueue): Promise<void> {
  // One owner per key, so any request's context can run them all.
  for (const { context } of queue.pending) {
    const requests = new Set(queue.pending)
    queue.pending.clear()
    const paths = new Set([...requests].flatMap((request) => request.paths))
    const controller = new AbortController()
    queue.running = { controller, paths, requests }
    const ignored = new Set(
      await getRuntimeGitIgnoredPaths(context, [...paths], controller.signal).catch(() => [])
    )
    for (const request of requests) {
      request.show(request.paths.filter((path) => ignored.has(path)))
    }
  }
  ignoredPathQueues.delete(key)
}

/** Runs one query per workspace at a time; requests it does not cover share the next one. */
function requestIgnoredPaths(key: string, request: IgnoredPathRequest): () => void {
  const queue = ignoredPathQueues.get(key) ?? { pending: new Set() }
  const { running } = queue
  if (
    running &&
    !running.controller.signal.aborted &&
    request.paths.every((path) => running.paths.has(path))
  ) {
    running.requests.add(request)
  } else {
    queue.pending.add(request)
    if (!running) {
      ignoredPathQueues.set(key, queue)
      void drainIgnoredPathQueue(key, queue)
    }
  }
  return () => {
    queue.pending.delete(request)
    const current = queue.running
    if (!current?.requests.delete(request)) {
      return
    }
    // React cleans up the old request just before the next one can join this query.
    queueMicrotask(() => {
      if (current.requests.size === 0) {
        current.controller.abort()
      }
    })
  }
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

    let cancel: (() => void) | undefined
    const show = (key: string, paths: string[]): void => {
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
      cancel = requestIgnoredPaths(key, {
        context: { target, worktreeId: activeWorktreeId, worktreePath, connectionId },
        paths: relativePaths,
        show: (paths) => show(key, paths)
      })
    }

    // Keep name filtering immediate. Once Git starts a batch it runs to completion.
    if (!shouldDebounceIgnoredQuery) {
      refresh()
      return cancel
    }

    const timer = window.setTimeout(refresh, FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      cancel?.()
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
