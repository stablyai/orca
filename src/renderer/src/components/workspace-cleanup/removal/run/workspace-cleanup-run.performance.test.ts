// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFacetCandidate as makeCandidate } from '../../query/workspace-cleanup-facet.test.fixture'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { createWorkspaceCleanupRunReporter } from './workspace-cleanup-run-reporter'
import {
  getWorkspaceCleanupRunCounts,
  useWorkspaceCleanupRunStore
} from './workspace-cleanup-run-store'

// Perf contract (#54819): workspace cleanup reports each failure as it happens and then replays
// every failure at batch completion. Replaying K identical failures over N rows must publish 0
// store updates (preserving run identity), and replaying changed failures must publish at most 1
// batched store update at both N and 10N rows.

const store = () => useWorkspaceCleanupRunStore.getState()

function runCompletionReplay(rowCount: number, failureCount: number, changeReason: boolean) {
  const batch = Array.from({ length: rowCount }, (_, index) =>
    makeCandidate({
      worktreeId: `repo-1::/repo/row-${rowCount}-${index}`,
      displayName: `row-${index}`
    })
  )
  const deletedCount = rowCount - failureCount
  const reporter = createWorkspaceCleanupRunReporter(store().startRun(batch))
  for (let i = 0; i < deletedCount; i += 1) {
    reporter.onRowRemoved(batch[i])
  }
  for (let i = deletedCount; i < rowCount; i += 1) {
    reporter.onRowFailed({
      worktreeId: batch[i].worktreeId,
      displayName: batch[i].displayName,
      message: `Initial failure ${i}`,
      canDeleteAnyway: i % 2 === 0
    })
  }

  const runBefore = store().run
  let publications = 0
  const unsubscribe = useWorkspaceCleanupRunStore.subscribe(() => {
    publications += 1
  })
  try {
    reporter.onResult({
      removedIds: batch.slice(0, deletedCount).map((entry) => entry.worktreeId),
      removedIdentities: batch.slice(0, deletedCount).map(getWorkspaceCleanupCandidateIdentity),
      failures: batch.slice(deletedCount).map((entry, offset) => {
        const index = deletedCount + offset
        return {
          worktreeId: entry.worktreeId,
          displayName: entry.displayName,
          message: changeReason ? `Updated failure ${index}` : `Initial failure ${index}`,
          canDeleteAnyway: changeReason ? false : index % 2 === 0
        }
      })
    })
  } finally {
    unsubscribe()
  }

  return {
    publications,
    sameRunIdentity: store().run === runBefore,
    batch,
    deletedCount
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  useWorkspaceCleanupRunStore.setState({ run: null, minimized: false })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('workspace cleanup run completion replay perf contract', () => {
  it('causes zero extra store publications when completion replays identical failures at N and 10N', () => {
    const small = runCompletionReplay(50, 40, false)
    expect(small.publications).toBe(0)
    expect(small.sameRunIdentity).toBe(true)

    const large = runCompletionReplay(500, 450, false)
    expect(large.publications).toBe(0)
    expect(large.sameRunIdentity).toBe(true)
  })

  it('publishes one store update when completion replay changes multiple failures at N and 10N', () => {
    const small = runCompletionReplay(50, 40, true)
    expect(small.publications).toBe(1)
    expect(small.sameRunIdentity).toBe(false)
    expect(getWorkspaceCleanupRunCounts(store().run!)).toEqual({
      total: 50,
      deleted: 10,
      failed: 40,
      settled: 50
    })
    expect(store().run!.rows[small.deletedCount].failure).toEqual({
      worktreeId: small.batch[small.deletedCount].worktreeId,
      displayName: small.batch[small.deletedCount].displayName,
      message: `Updated failure ${small.deletedCount}`,
      canDeleteAnyway: false
    })

    const large = runCompletionReplay(500, 450, true)
    expect(large.publications).toBe(1)
    expect(large.sameRunIdentity).toBe(false)
    expect(getWorkspaceCleanupRunCounts(store().run!)).toEqual({
      total: 500,
      deleted: 50,
      failed: 450,
      settled: 500
    })
  })
})
