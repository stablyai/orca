import { useEffect, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { getConnectionIdForWorktreeCopy } from '@/lib/workspace/ownership/connection-owner-resolution'
import { useAppStore } from '@/store/index'
import { getRuntimeGitIgnoredPaths } from '@/runtime/source-control/git/runtime-git-status-client'
import { buildIgnoredSet } from '#shared/git/status/git-path-decoration'
import { getWorktreeGitOwnerTarget } from '../../source-control/sync/worktree-git-owner-target'
import {
  createFileExplorerWorktreeSnapshots,
  fileExplorerWorktreeSnapshotKey
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'

const EMPTY_IGNORED_PATHS: readonly string[] = []
const FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS = 300

type IgnoredPathResult = {
  activeWorktreeId: string
  hostId?: ExecutionHostId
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
  hostId,
  ignoredPathResult,
  worktreePath
}: {
  activeWorktreeId: string | null
  canLoadIgnoredPaths: boolean
  hostId?: ExecutionHostId
  ignoredPathResult: IgnoredPathResult | null
  worktreePath: string | null
}): readonly string[] {
  if (!canLoadIgnoredPaths || !activeWorktreeId || !worktreePath) {
    return EMPTY_IGNORED_PATHS
  }
  // Same-host switches keep Files mounted, so fall back to this workspace's last answer until git replies.
  const result =
    ignoredPathResult?.activeWorktreeId === activeWorktreeId &&
    ignoredPathResult.worktreePath === worktreePath &&
    ignoredPathResult.hostId === hostId
      ? ignoredPathResult
      : lastIgnoredPathResults.peek(
          fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath, hostId)
        )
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
    queue.running = { controller, requests }
    const answer = await getRuntimeGitIgnoredPaths(context, [...paths], controller.signal).catch(
      () => []
    )
    // Windows hosts answer with backslashes; the explorer asks with '/'.
    const ignored = buildIgnoredSet(answer, context.worktreePath)
    for (const request of requests) {
      request.show(request.paths.filter((path) => ignored.has(path)))
    }
  }
  ignoredPathQueues.delete(key)
}

/** One query runs per workspace; later requests share the next, as a started one may predate their change. */
function requestIgnoredPaths(key: string, request: IgnoredPathRequest): () => void {
  const queue = ignoredPathQueues.get(key) ?? { pending: new Set() }
  queue.pending.add(request)
  if (!ignoredPathQueues.has(key)) {
    ignoredPathQueues.set(key, queue)
    void drainIgnoredPathQueue(key, queue)
  }
  return () => {
    queue.pending.delete(request)
    const { running } = queue
    if (running?.requests.delete(request) && running.requests.size === 0) {
      running.controller.abort()
    }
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
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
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
          : { activeWorktreeId, hostId: scopedHostId, paths, worktreePath }
      lastIgnoredPathResults.keep(key, result)
      setIgnoredPathResult(result)
    }
    const refresh = (): void => {
      const connectionId =
        (scopedHostId
          ? getConnectionIdForWorktreeCopy(useAppStore.getState(), activeWorktreeId, scopedHostId)
          : getConnectionId(activeWorktreeId)) ?? undefined
      const target = getWorktreeGitOwnerTarget(activeWorktreeId, scopedHostId)
      if (!target) {
        return
      }
      // The workspace can change hosts before React cleans up the old request.
      const key = fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath, scopedHostId)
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
    scopedHostId,
    shouldDebounceIgnoredQuery,
    worktreePath
  ])

  return getEffectiveFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths,
    hostId: scopedHostId,
    ignoredPathResult,
    worktreePath
  })
}
