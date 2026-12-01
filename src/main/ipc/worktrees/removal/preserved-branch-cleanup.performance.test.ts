import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { MAX_PRESERVED_BRANCH_CLEANUP_TARGETS } from '../../../../shared/git/branches/preserved-branch-cleanup'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { RuntimePreservedBranchCleanup } from '../../../runtime/repositories/runtime-preserved-branch-cleanup'
import {
  getPreservedBranchCleanupTarget,
  preservedBranchCleanupByScope,
  rememberPreservedBranchCleanupTarget
} from './preserved-branch-cleanup'

describe('preserved-branch cleanup retention perf contract', () => {
  afterEach(() => {
    preservedBranchCleanupByScope.clear()
  })

  it('bounds retained entries across 750 and 7,500 abandoned targets while keeping live targets usable', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getRepos/getRepo are read after target lookup.
    const emptyStore = Object.assign({} as RuntimeStore, {
      getRepos: () => [],
      getRepo: () => undefined
    })
    for (const total of [750, 7_500]) {
      preservedBranchCleanupByScope.clear()
      const runtimeCleanup = new RuntimePreservedBranchCleanup(() => emptyStore)
      for (let i = 0; i < total; i += 1) {
        const worktreeId = `repo::wt-${i}`
        const branchName = `feature-${i}`
        const head = String(i).padStart(40, '0')
        const result = { preservedBranch: { branchName, head } }
        rememberPreservedBranchCleanupTarget(
          worktreeId,
          LOCAL_EXECUTION_HOST_ID,
          result,
          head,
          undefined
        )
        runtimeCleanup.remember(worktreeId, undefined, result, head, undefined)
      }

      expect(preservedBranchCleanupByScope.size).toBe(MAX_PRESERVED_BRANCH_CLEANUP_TARGETS)
      // Verify the most recent target is still resolvable while evicted ones are rejected.
      const last = total - 1
      const lastId = `repo::wt-${last}`
      const lastBranch = `feature-${last}`
      const lastHead = String(last).padStart(40, '0')
      expect(
        getPreservedBranchCleanupTarget(lastId, lastBranch, lastHead, LOCAL_EXECUTION_HOST_ID)
      ).toMatchObject({
        worktreeId: lastId,
        branchName: lastBranch,
        head: lastHead
      })
      expect(() =>
        getPreservedBranchCleanupTarget(
          'repo::wt-0',
          'feature-0',
          '0'.repeat(40),
          LOCAL_EXECUTION_HOST_ID
        )
      ).toThrow('No preserved branch cleanup is pending')
      await expect(
        runtimeCleanup.forceDelete(`id:${lastId}`, lastBranch, lastHead)
      ).rejects.toThrow('repo_not_found')
      await expect(
        runtimeCleanup.forceDelete('id:repo::wt-0', 'feature-0', '0'.repeat(40))
      ).rejects.toThrow('No preserved branch cleanup is pending')
    }
  })
})
