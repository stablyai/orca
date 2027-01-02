import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const NO_INPUT = {}

type LastBranchCommits = { branch: string | null; count: number }

/** The branch's commit count as last compared, kept between launches so the Commits row opens with it. */
export const lastBranchCommitsFamily = defineHostQuery<typeof NO_INPUT, LastBranchCommits>({
  family: 'git.lastBranchCommits',
  persist: {
    version: 1,
    dataSchema: z.object({ branch: z.string().nullable(), count: z.number() })
  }
})

/** The count to show: the compare's own, else the last one known for this branch. */
export function useBranchCommitCount({
  host,
  target,
  branch,
  compared,
  shown
}: {
  host: { hostId: string; client: RpcClient | null }
  target: HostQueryTarget
  branch: string | null
  /** From this HEAD's own compare. */
  compared: number | undefined
  /** From the compare on screen, which can be the previous HEAD's. */
  shown: number | undefined
}): number | undefined {
  const queryClient = useQueryClient()
  const { hostId } = host
  const { data: last } = useHostQuery(lastBranchCommitsFamily, host, target, NO_INPUT)
  useEffect(() => {
    if (compared !== undefined) {
      queryClient.setQueryData<LastBranchCommits>(
        hostQueryKey(hostId, lastBranchCommitsFamily.family, target, NO_INPUT),
        { branch, count: compared }
      )
    }
  }, [branch, compared, hostId, queryClient, target])
  return shown ?? (last?.branch === branch ? last.count : undefined)
}
