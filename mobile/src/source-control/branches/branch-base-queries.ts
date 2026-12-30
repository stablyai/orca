import type { QueryClient } from '@tanstack/react-query'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../src/shared/worktree/id'
import { defineHostQuery, hostQueryOptions } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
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

const REREAD_AFTER_MS = 60_000

// Keyed by the branch a status read named: a saved base counts only for the branch it was saved on.
export const savedBaseRefsQuery = defineHostQuery<{ branch: string | null }, MobileSavedBaseRefs>({
  family: 'git.savedBaseRefs',
  staleTime: (query) => (query.state.data?.complete === false ? 0 : REREAD_AFTER_MS),
  signal: {
    events: ['worktreesChanged', 'reposChanged'],
    floorMs: 10_000,
    matches: (event, target) =>
      target.exec === LOCAL_EXECUTION_HOST_ID &&
      (event.type !== 'worktreesChanged' ||
        (!event.sortOrderOnly && event.repoId === getRepoIdFromWorktreeId(target.worktree ?? '')))
  },
  // A lost request names no base, so the last ones stay until it is asked again.
  keepCached: (read, cached) => (read.complete || !cached ? read : { ...cached, complete: false }),
  fetch: (client, target) => readMobileSavedBaseRefs(client, target.worktree ?? '')
})

/** `error` is an answer: a compare with a saved base goes on without the default. */
export type DefaultBaseRefRead = MobileDefaultBaseRef & { error: string | null }

export const defaultBaseRefQuery = defineHostQuery<Record<string, never>, DefaultBaseRefRead>({
  family: 'git.defaultBaseRef',
  staleTime: (query) =>
    query.state.data?.error || query.state.data?.refused ? 0 : REREAD_AFTER_MS,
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
    // Changes, under both screens, reads an old answer again; a marked, partial or refused one is read here.
    saved: () =>
      queryClient.fetchQuery({
        ...hostQueryOptions(savedBaseRefsQuery, client, hostId, target, { branch }),
        staleTime: (query) => (query.state.data?.complete === false ? 0 : Infinity)
      }),
    repoDefault: async () => {
      const { error, ...read } = await queryClient.fetchQuery({
        ...hostQueryOptions(defaultBaseRefQuery, client, hostId, target, {}),
        staleTime: (query) => (query.state.data?.error || query.state.data?.refused ? 0 : Infinity)
      })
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
    void queryClient.invalidateQueries({
      queryKey: ['orca', hostId, family, target],
      refetchType: 'none'
    })
  }
}
