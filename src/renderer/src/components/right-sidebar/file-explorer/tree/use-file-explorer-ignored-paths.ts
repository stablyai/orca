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

const lastIgnoredPathResults = createFileExplorerWorktreeSnapshots<IgnoredPathResult>()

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
  return result?.paths ?? EMPTY_IGNORED_PATHS
}

type Query = {
  context: Parameters<typeof getRuntimeGitIgnoredPaths>[0]
  paths: readonly string[]
  show: (paths: string[]) => void
}

type Batch = { owner: string; paths: Set<string>; callers: Set<Query> }
type Queue = { running?: Batch; pending: Set<Query> }
const queries = new Map<string, Queue>()

function ownerKey({ target, connectionId }: Query['context']): string {
  return JSON.stringify([target.kind === 'environment' ? target.environmentId : null, connectionId])
}

async function drain(key: string, queue: Queue): Promise<void> {
  for (const first of queue.pending) {
    const owner = ownerKey(first.context)
    const paths = new Set<string>()
    const callers = new Set<Query>()
    for (const next of queue.pending) {
      if (ownerKey(next.context) === owner) {
        queue.pending.delete(next)
        callers.add(next)
        for (const path of next.paths) {
          paths.add(path)
        }
      }
    }
    queue.running = { owner, paths, callers }
    const ignored = new Set<string>()
    const requested = [...paths]
    // A merged tree and search request can exceed the git.checkIgnored RPC limit.
    const limit = 2000
    for (let start = 0; start < requested.length; start += limit) {
      const chunk = requested.slice(start, start + limit)
      const result = await getRuntimeGitIgnoredPaths(first.context, chunk).catch(() => [])
      for (const path of result) {
        ignored.add(path)
      }
    }
    for (const caller of callers) {
      caller.show(caller.paths.filter((path) => ignored.has(path)))
    }
  }
  queries.delete(key)
}

function requestIgnoredPaths(key: string, query: Query): () => void {
  const queue: Queue = queries.get(key) ?? { pending: new Set() }
  const batch = queue.running
  if (
    batch &&
    batch.owner === ownerKey(query.context) &&
    query.paths.every((path) => batch.paths.has(path))
  ) {
    batch.callers.add(query)
  } else {
    queue.pending.add(query)
    if (!batch) {
      queries.set(key, queue)
      void drain(key, queue)
    }
  }
  return () => {
    queue.pending.delete(query)
    queue.running?.callers.delete(query)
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
    const show = (paths: string[]): void => {
      const result = { activeWorktreeId, paths, worktreePath }
      lastIgnoredPathResults.keep(
        fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath),
        result
      )
      setIgnoredPathResult(result)
    }
    const refresh = (): void => {
      const connectionId = getConnectionId(activeWorktreeId) ?? undefined
      const target = getWorktreeGitOwnerTarget(activeWorktreeId)
      if (!target) {
        return
      }
      cancel = requestIgnoredPaths(
        fileExplorerWorktreeSnapshotKey(activeWorktreeId, worktreePath),
        {
          context: { target, worktreeId: activeWorktreeId, worktreePath, connectionId },
          paths: relativePaths,
          show
        }
      )
    }
    // Debounce filter changes before launching uncancellable Git query chains; visible name filtering stays immediate.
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
