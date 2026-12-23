import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryKey } from '../../../query/host-query-key'
import { createOrcaQueryClient } from '../../../query/orca-query-client'
import { reviewBuildBranchCompareCache } from './mobile-diff-review-branch-compare-cache'
import type { BranchCompareLoadResult } from './mobile-diff-review-loaders'

it('reads the branch again when Retry follows an invalid base at the same head', async () => {
  const queryClient = createOrcaQueryClient()
  const host = { hostId: 'paired-desktop', client: createFakeRpcClient() }
  const target = { exec: 'local' as const, worktree: 'repo::/work/topic' }
  const key = { baseRef: 'origin/main', head: 'topic-head' }
  const cache = () =>
    reviewBuildBranchCompareCache(queryClient, host, target, {
      isCurrent: () => true,
      onStale: () => {},
      onSettled: () => {}
    })
  const invalid: BranchCompareLoadResult = {
    result: {
      summary: {
        status: 'invalid-base',
        baseRef: key.baseRef,
        headOid: key.head,
        changedFiles: 0
      },
      entries: []
    }
  }
  const restored: BranchCompareLoadResult = {
    result: {
      summary: {
        status: 'ready',
        baseRef: key.baseRef,
        headOid: key.head,
        mergeBase: 'base-head',
        changedFiles: 1
      },
      entries: [{ path: 'notes.md', status: 'modified' }]
    }
  }

  try {
    await cache()(key, async () => invalid)
    const queryKey = hostQueryKey(host.hostId, 'git.branchCompare', target, key)
    // Git change signals still need the failed comparison's query.
    expect(queryClient.getQueryData(queryKey)).toEqual(invalid)
    expect(await cache()(key, async () => restored)).toEqual(restored)
  } finally {
    queryClient.clear()
  }
})
