import { getRuntimeGitRefs } from '@/runtime/source-control/git/runtime-git-status-client'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { GIT_HISTORY_REFS_CAPABILITY } from '#shared/source-control/runtime/git-graph-capabilities'
import type { GitHistoryItemRef } from '#shared/git/history/git-history-types'
import type { gitGraphScope } from '@/lib/source-control/graph/git-graph-tab'
import { runWithFinally } from '@/lib/run-with-finally'

type GitGraphScope = NonNullable<ReturnType<typeof gitGraphScope>>

/** One ref search runs at a time; a newer one replaces the one that waits. */
export type GitGraphRefRequests = { running: boolean; pending?: () => Promise<void> }

/** Whether the workspace's host can list its branches and tags; an older server can't. */
export function gitGraphHostListsRefs(scope: GitGraphScope): Promise<boolean> {
  return scope.target.kind === 'local'
    ? Promise.resolve(true)
    : runtimeEnvironmentSupportsCapability(scope.target.environmentId, GIT_HISTORY_REFS_CAPABILITY)
}

export function searchGitGraphRefs(
  scope: GitGraphScope,
  worktreeId: string,
  query: string
): Promise<GitHistoryItemRef[]> {
  return getRuntimeGitRefs(
    {
      target: scope.target,
      worktreeId,
      worktreePath: scope.worktree.path,
      connectionId: scope.connectionId ?? undefined
    },
    query
  )
}

/** Runs the waiting search, then any that arrived meanwhile; does nothing while another call does so. */
export async function runPendingGitGraphRefRequests(queue: GitGraphRefRequests): Promise<void> {
  if (queue.running) {
    return
  }
  queue.running = true
  await runWithFinally(
    async () => {
      while (queue.pending) {
        const next = queue.pending
        queue.pending = undefined
        await next()
      }
    },
    () => {
      queue.running = false
    }
  )
}
