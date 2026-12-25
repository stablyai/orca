import { expect, it, vi } from 'vitest'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'

vi.mock('./worktree-meta-persist', () => ({ persistWorktreeMeta: vi.fn(async () => {}) }))

/** Detected-row ids read by the store write that re-ranks every workspace, as a first manual drop does. */
function detectedRowReads(count: number): number {
  let reads = 0
  const store = createTestStore()
  const ids = Array.from({ length: count }, (_, index) => `repo-${index % 10}::/wt-${index}`)
  const detectedWorktreesByRepo = Object.fromEntries(
    Array.from({ length: 10 }, (_, repo) => {
      const repoId = `repo-${repo}`
      const worktrees = ids
        .filter((id) => id.startsWith(`${repoId}::`))
        .map((id): DetectedWorktree => {
          const row = {
            ...makeWorktree({ id, repoId, hostId: 'local' }),
            ownership: 'orca-managed' as const,
            selectedCheckout: false,
            visible: true
          }
          const get = (): string => {
            reads += 1
            return id
          }
          return Object.defineProperty(row, 'id', { enumerable: true, get })
        })
      return [repoId, { repoId, authoritative: true, source: 'git' as const, worktrees }]
    })
  )
  store.setState({ detectedWorktreesByRepo })
  let readsBySet = 0
  const stop = store.subscribe(() => {
    readsBySet = reads
    stop()
  })
  reads = 0
  void store.getState().updateWorktreesMeta(
    ids.map((worktreeId, index) => ({
      worktreeId,
      updates: { manualOrder: index + 1 },
      executionHostId: 'local' as const
    }))
  )
  return readsBySet
}

// #77006: the first manual drop rescanned every known workspace once per workspace it ranked.
it('re-ranking every workspace reads each detected row a fixed number of times', () => {
  expect(detectedRowReads(100)).toBe(400)
  expect(detectedRowReads(1000)).toBe(4000)
})
