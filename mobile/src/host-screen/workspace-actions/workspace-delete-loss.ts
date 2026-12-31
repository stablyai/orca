import { useEffect, useEffectEvent, useState } from 'react'
import {
  focusManager,
  useQueryClient,
  type QueryClient,
  type UseQueryResult
} from '@tanstack/react-query'
import * as z from 'zod'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { isFolderWorkspaceInstanceId, splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { useShownAfter } from '../../components/motion/use-shown-after'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { hostQueryKey } from '../../query/host-query-key'
import {
  gitStatusSummaryQuery,
  serverGitStatusSummaryQuery
} from '../../source-control/changes/mobile-git-status-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

type AtRiskLocalFiles = Pick<
  WorktreeAtRiskLocalFiles,
  'count' | 'samplePaths' | 'complete' | 'archiveHookOnlyInCheckout'
>

// Hosts from before phones could ask refuse it; the confirm then names no ignored files.
const atRiskLocalFilesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'git.at-risk-local-files-or-skip',
    method: 'git.atRiskLocalFiles',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'at-risk-local-files',
      z.looseObject({
        count: z.number(),
        samplePaths: z.array(z.string()),
        complete: z.boolean(),
        archiveHookOnlyInCheckout: z.literal(true).optional()
      })
    )
  })
)

function isOlderHostRefusal(code: string): boolean {
  return code === 'method_not_found' || code === 'forbidden'
}

// Each read walks the worktree's ignored files, so a reopened confirm reuses a recent answer.
const atRiskLocalFilesQuery = defineHostQuery({
  family: 'git.atRiskLocalFiles',
  staleTime: 15_000,
  fetch: async (client: RpcClient, target): Promise<AtRiskLocalFiles | null> => {
    const outcome = await atRiskLocalFilesRead.request(client, {
      worktree: `id:${target.worktree ?? ''}`
    })
    // Only an older host's refusal means "no scan"; any other refusal is a scan that failed.
    if (!outcome.ok && !isOlderHostRefusal(outcome.error.code)) {
      throw new Error('Ignored-files scan failed')
    }
    const reply = atRiskLocalFilesRead.interpret(outcome)
    return reply.accepted ? reply.value : null
  }
})

// Delete waits this long for the check; past it, the confirm says what is still unknown.
const CHECK_LIMIT_MS = 2000

/** When the person last began looking: the confirm opened, the app came back or the computer reconnected. */
function useLookingSince(
  client: RpcClient | null,
  askAgain: (queries: QueryClient) => void
): number {
  const [since, setSince] = useState(Date.now)
  const queries = useQueryClient()
  const onBack = useEffectEvent(() => {
    setSince(Date.now())
    askAgain(queries)
  })
  useEffect(() => {
    const stopFocus = focusManager.subscribe((focused) => {
      if (focused) {
        onBack()
      }
    })
    // Every read of this computer is asked again as it reconnects (host-connection-invalidation).
    const stopState = client?.onStateChange((state) => {
      if (state === 'connected') {
        setSince(Date.now())
      }
    })
    return () => {
      stopFocus()
      stopState?.()
    }
  }, [client])
  return since
}

/** Being asked again with only an answer from before `since`, which may miss the newest changes. */
function isUnanswered(
  query: Pick<UseQueryResult, 'isPending' | 'isFetching' | 'dataUpdatedAt' | 'errorUpdatedAt'>,
  since: number
): boolean {
  return (
    query.isPending ||
    (query.isFetching && Math.max(query.dataUpdatedAt, query.errorUpdatedAt) < since)
  )
}

export type WorkspaceDeleteLoss =
  | { kind: 'none' }
  | { kind: 'checking' }
  | { kind: 'unchecked' }
  | { kind: 'known'; changeCount: number; ignoredFiles: AtRiskLocalFiles | null }

/** Force skips Git's own check for changes, so only a confirm that named them, or said it could not check, allows it. */
export function deleteLossAllowsForce(loss: WorkspaceDeleteLoss, row: Worktree): boolean {
  return (
    row.recipeEnvironment !== undefined ||
    loss.kind === 'none' ||
    loss.kind === 'unchecked' ||
    (loss.kind === 'known' && loss.changeCount > 0)
  )
}

export function isFolderWorkspaceRemoval(row: Worktree): boolean {
  // Task Folders share the instance suffix but check out members under a separate root, and a recipe
  // environment is destroyed with its workspace.
  return (
    folderIdOfSelector(row.worktreeId) !== undefined ||
    (row.workspaceKind === 'git' &&
      row.isMainWorktree === false &&
      row.recipeEnvironment === undefined &&
      row.branch === '' &&
      isFolderWorkspaceInstanceId(row.worktreeId) &&
      Boolean(row.path) &&
      splitWorktreeIdForFilesystem(row.worktreeId)?.worktreePath === row.path)
  )
}

/** What desktop's delete dialog warns about, read on the row's own host: uncommitted changes and
 *  ignored files only this worktree holds. Folder rows and primary checkouts lose no files. */
export function useWorkspaceDeleteLoss(args: {
  hostId: string
  /** The client that reaches the row's host, or null when it can't be reached. */
  rowClient: RpcClient | null
  routeHost: ExecutionHostId | undefined
  row: Worktree
}): WorkspaceDeleteLoss {
  const { hostId, rowClient, routeHost, row } = args
  const enabled = !isFolderWorkspaceRemoval(row) && row.isMainWorktree !== true
  const host = { hostId, client: enabled ? rowClient : null }
  const target = { exec: routeHost ?? LOCAL_EXECUTION_HOST_ID, worktree: row.worktreeId }
  const statusQuery = routeHost ? serverGitStatusSummaryQuery : gitStatusSummaryQuery
  const status = useHostQuery(statusQuery, host, target, {})
  const ignored = useHostQuery(atRiskLocalFilesQuery, host, target, {})
  const since = useLookingSince(host.client, (queries) => {
    for (const { family } of [statusQuery, atRiskLocalFilesQuery]) {
      const queryKey = hostQueryKey(hostId, family, target, {})
      // A first read still out was asked before the app left, and a refetch alone would join it.
      void queries.cancelQueries({ queryKey })
      void queries.refetchQueries({ queryKey })
    }
  })
  const statusOut = isUnanswered(status, since)
  const ignoredOut = isUnanswered(ignored, since)
  const pending = rowClient !== null && (statusOut || ignoredOut)
  const overdue = useShownAfter(pending, CHECK_LIMIT_MS, since)
  if (!enabled) {
    return { kind: 'none' }
  }
  if (!rowClient) {
    return { kind: 'unchecked' }
  }
  if (pending && !overdue) {
    return { kind: 'checking' }
  }
  if (status.data?.kind !== 'ready' || status.data.status.readError) {
    return { kind: 'unchecked' }
  }
  const changeCount = status.data.status.entries.length
  // null is a host that predates the scan; undefined is a scan that failed or is still out, which is never "no files".
  const ignoredFiles =
    ignored.isError || ignored.data === undefined || ignoredOut
      ? { count: 0, samplePaths: [], complete: false }
      : ignored.data
  const hasKnownWarning =
    changeCount > 0 ||
    (ignoredFiles !== null && (ignoredFiles.count > 0 || ignoredFiles.archiveHookOnlyInCheckout))
  // A refresh that failed or is still out leaves the last payload, and an old clean count proves nothing.
  if ((status.isError || statusOut) && !hasKnownWarning) {
    return { kind: 'unchecked' }
  }
  return { kind: 'known', changeCount, ignoredFiles }
}
