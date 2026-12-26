// Perf contract (follow-up to #54723 — 31.5s renderer freeze incident on 3,500-worktree repos):
// coalesced fetchWorktrees waiters sharing one settled scan must merge once per scope while the
// repo's store slices remain unchanged, instead of running mergeFetchedWorktrees per waiter.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HostQualifiedDetectedWorktreeResult,
  ListDetectedWorktreesArgs
} from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'

function makeDetectedWorktree(repoId: string, index: number): DetectedWorktree {
  const path = `/repos/${repoId}/wt-${index}`
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: `head-${index}`,
    branch: `refs/heads/branch-${index}`,
    isBare: false,
    isMainWorktree: index === 0,
    displayName: `branch-${index}`,
    displayNameMode: 'automatic',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: index,
    lastActivityAt: 1000 + index,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

describe('fetchWorktrees coalesced waiter merge perf contract', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup for node environment
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  })

  it('merges a coalesced local listing once across joined waiters while honoring independent scans', async () => {
    const repoId = 'repo-large'
    let resolveScan!: (result: HostQualifiedDetectedWorktreeResult) => void
    const listDetected = vi.fn(
      (args: ListDetectedWorktreesArgs) =>
        new Promise<HostQualifiedDetectedWorktreeResult>((resolve) => {
          resolveScan = (value) => resolve({ ...value, providerRequestId: args.providerRequestId })
        })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fetchWorktrees local path reads only worktrees.listDetected and optional cancelListDetected.
    globalThis.window = {
      api: {
        worktrees: {
          listDetected,
          cancelListDetected: vi.fn(async () => undefined)
        }
      }
    } as unknown as Window & typeof globalThis

    const store = createTestStore()
    seedStore(store, {
      repos: [
        {
          id: repoId,
          path: `/repos/${repoId}`,
          displayName: repoId,
          badgeColor: '#000',
          addedAt: 0
        }
      ]
    })

    const updateSpy = vi.spyOn(store.getState(), 'updateAgentStatusState')
    const rows = [makeDetectedWorktree(repoId, 0), makeDetectedWorktree(repoId, 1)]

    // Launch 8 concurrent callers that coalesce onto one local provider request.
    const waiters = Array.from({ length: 8 }, () =>
      store.getState().fetchWorktrees(repoId, { suppressRemoteLineageRefresh: true })
    )
    expect(listDetected).toHaveBeenCalledTimes(1)

    resolveScan({
      providerRequestId: listDetected.mock.calls[0]![0].providerRequestId,
      status: 'complete',
      repoId,
      authority: { kind: 'local', executionHostId: 'local' },
      result: {
        repoId,
        authoritative: true,
        source: 'git',
        catalogVersion: { epoch: 'e1', sequence: 1 },
        worktrees: rows
      }
    })

    const outcomes = await Promise.all(waiters)
    expect(outcomes).toEqual(Array.from({ length: 8 }, () => true))
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(store.getState().worktreesByRepo[repoId]?.map((w) => w.id)).toEqual(
      rows.map((row) => row.id)
    )

    // A subsequent independent listing with a new result object must still merge once.
    updateSpy.mockClear()
    const nextRows = [...rows, makeDetectedWorktree(repoId, 2)]
    const second = store.getState().fetchWorktrees(repoId, { suppressRemoteLineageRefresh: true })
    expect(listDetected).toHaveBeenCalledTimes(2)
    resolveScan({
      providerRequestId: listDetected.mock.calls[1]![0].providerRequestId,
      status: 'complete',
      repoId,
      authority: { kind: 'local', executionHostId: 'local' },
      result: {
        repoId,
        authoritative: true,
        source: 'git',
        catalogVersion: { epoch: 'e1', sequence: 2 },
        worktrees: nextRows
      }
    })
    expect(await second).toBe(true)
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(store.getState().worktreesByRepo[repoId]?.map((w) => w.id)).toEqual(
      nextRows.map((row) => row.id)
    )
  })
})
