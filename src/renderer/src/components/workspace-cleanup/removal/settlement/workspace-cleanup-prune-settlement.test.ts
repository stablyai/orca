import { expect, it } from 'vitest'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { makeFacetCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import { startWorkspaceCleanupBackgroundRemoval } from './workspace-cleanup-background-removal'

it.each(['another removal', 'snapshot finalization'])(
  'keeps a replacement and its parent when a nested delete finishes during %s',
  async (phase) => {
    const root = makeFacetCandidate({ worktreeId: 'root', path: '/repo' })
    const parent = makeFacetCandidate({ worktreeId: 'parent', path: '/repo/nested' })
    const child = makeFacetCandidate({ worktreeId: 'child', path: '/repo/nested/child' })
    const other = makeFacetCandidate({ worktreeId: 'other', path: '/other' })
    const inBatch = phase === 'another removal'
    const pending = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const settled = Promise.withResolvers<void>()
    const batch = Promise.withResolvers<WorkspaceCleanupRemoveResult>()
    const removed = (row: typeof root) => ({
      removedIds: [row.worktreeId],
      removedIdentities: [getWorkspaceCleanupCandidateIdentity(row)],
      failures: []
    })
    const releaseChild = () => {
      pending.resolve(removed(child))
      return settled.promise
    }

    startWorkspaceCleanupBackgroundRemoval({
      candidates: inBatch ? [root, parent, child, other] : [root, parent, child],
      removalTimeoutMs: 1,
      removalSettlementGraceMs: 0,
      snapshotPruneBatch: {
        batchId: 'snapshot',
        begin: async () => {},
        finish: inBatch ? async () => {} : releaseChild
      },
      removeCandidates: async ([id]) => {
        if (id === 'child') {
          return pending.promise
        }
        if (id === 'other') {
          await releaseChild()
          return removed(other)
        }
        return id === 'root'
          ? removed(root)
          : {
              removedIds: [],
              removedIdentities: [],
              keptReplacementFolders: [{ worktreeId: id, displayName: 'Replacement' }],
              failures: []
            }
      },
      onProgress: ({ removedCount }) => {
        if (removedCount === 1) {
          settled.resolve()
        }
      },
      onResult: batch.resolve,
      onError: batch.reject
    })

    await expect(batch.promise).resolves.toMatchObject({
      removedIds: inBatch ? ['child', 'other'] : ['child'],
      keptReplacementFolders: [{ worktreeId: 'parent' }],
      failures: [{ worktreeId: 'root', reasonCode: 'nested-workspace-failed', provisional: false }]
    })
  }
)
