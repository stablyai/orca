import type { FetchQueryOptions, QueryClient } from '@tanstack/react-query'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
import { markHostQueriesStale, type HostQuerySignal } from '../../query/host-event-router'
import { defineHostQuery, hostQueryOptions } from '../../query/host-query'
import { hostQueryKey, type HostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { gitStatusQuery, type GitStatusRead } from '../changes/mobile-git-status-query'
import {
  readMobileDefaultBaseRef,
  readMobileSavedBaseRefs,
  type MobileBaseRefReads,
  type MobileSavedBaseRefs
} from './mobile-branch-base-ref'
import { branchCompareFailureMessage } from './mobile-branch-compare-outcome'
import type { MobileDefaultBaseRef } from './mobile-repo-base-ref-operations'

// The paired computer signals a changed base for its own and its SSH repos; a relayed server's go unheard.
const baseChangeSignal: HostQuerySignal = {
  events: ['worktreesChanged', 'reposChanged'],
  floorMs: 10_000,
  matches: (event, target) =>
    event.type !== 'worktreesChanged' ||
    (!event.sortOrderOnly && event.repoId === getRepoIdFromWorktreeId(target.worktree ?? ''))
}

const basesFreshFor = ({ queryKey }: { queryKey: HostQueryKey }) =>
  parseExecutionHostId(queryKey[3].exec)?.kind === 'runtime' ? 60_000 : 5 * 60_000

const shortBranch = (ref: string) => ref.replace(/^refs\/heads\//, '')

// Keyed by the branch a status read named: a saved base counts only for the branch it was saved on.
export const savedBaseRefsQuery = defineHostQuery<{ branch: string | null }, MobileSavedBaseRefs>({
  family: 'git.savedBaseRefs',
  // A checkout between the two reads leaves another branch's base here, so that answer is not kept.
  staleTime: (query) => {
    const { complete, branch } = query.state.data ?? {}
    const asked = String(query.queryKey[4].branch ?? '')
    return complete === false || (branch && shortBranch(branch) !== shortBranch(asked))
      ? 0
      : basesFreshFor(query)
  },
  signal: baseChangeSignal,
  // A lost request names no base, so the last ones stay until it is asked again.
  keepCached: (read, cached) => (read.complete || !cached ? read : { ...cached, complete: false }),
  fetch: (client, target) => readMobileSavedBaseRefs(client, target.worktree ?? '')
})

/** `error` is an answer: a compare with a saved base goes on without the default. */
export type DefaultBaseRefRead = MobileDefaultBaseRef & { error: string | null }

export const defaultBaseRefQuery = defineHostQuery<Record<string, never>, DefaultBaseRefRead>({
  family: 'git.defaultBaseRef',
  staleTime: (query) =>
    query.state.data?.error || query.state.data?.refused ? 0 : basesFreshFor(query),
  fetch: (client, target) =>
    readMobileDefaultBaseRef(client, target.worktree ?? '').then(
      (read) => ({ ...read, error: null }),
      (error: unknown) => ({
        baseRef: null,
        refused: false,
        error: branchCompareFailureMessage(error)
      })
    )
})

/** Reads through the cache, but never takes an answer that was on its way when the bases were marked old. */
async function readUnmarked<TData>(
  queryClient: QueryClient,
  options: FetchQueryOptions<TData, Error, TData, HostQueryKey>
): Promise<TData> {
  const state = queryClient.getQueryState(options.queryKey)
  if (!state?.isInvalidated || state.fetchStatus === 'idle') {
    return queryClient.fetchQuery(options)
  }
  await queryClient.fetchQuery(options).catch(() => {})
  return queryClient.fetchQuery({ ...options, staleTime: 0 })
}

/** The bases Changes, Commits and Review share for the branch last read; null while no status names one. */
export function sharedBaseRefReads(
  queryClient: QueryClient,
  { hostId, client }: { hostId: string; client: RpcClient },
  target: HostQueryTarget
): MobileBaseRefReads | null {
  const read = queryClient.getQueryData<GitStatusRead>(
    hostQueryKey(hostId, gitStatusQuery.family, target, {})
  )
  if (read?.kind !== 'ready') {
    return null
  }
  const branch = read.status.branch ?? null
  return {
    saved: () =>
      readUnmarked(
        queryClient,
        hostQueryOptions(savedBaseRefsQuery, client, hostId, target, { branch })
      ),
    repoDefault: async () => {
      const { error, ...read } = await readUnmarked(
        queryClient,
        hostQueryOptions(defaultBaseRefQuery, client, hostId, target, {})
      )
      if (error) {
        throw new Error(error)
      }
      return read
    }
  }
}

/** Marks what was read about the branch's bases old, so the next read asks the computer. */
export function markBranchBasesStale(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget
): void {
  for (const { family } of [savedBaseRefsQuery, defaultBaseRefQuery]) {
    markHostQueriesStale(queryClient, hostId, family, target)
  }
}
