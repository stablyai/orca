import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HostQualifiedDetectedWorktreeResult,
  ListDetectedWorktreesArgs
} from '#shared/worktree/catalog/detected-worktree-provider-contract'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { removeOrphanProjectState } from '../../../repos/orphan-project-removal'
import {
  beginOrphanProjectRemoval,
  captureOrphanRemovalListingToken,
  isCurrentOrphanRemovalListing
} from './orphan-project-removal-fence'

describe('orphan project refresh fence', () => {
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

  it('rejects listings started before or during removal and accepts fresh listings after', () => {
    const before = captureOrphanRemovalListingToken('repo', 'local')
    const finish = beginOrphanProjectRemoval('repo', 'local')
    const during = captureOrphanRemovalListingToken('repo', 'local')

    expect(isCurrentOrphanRemovalListing(before)).toBe(false)
    expect(isCurrentOrphanRemovalListing(during)).toBe(false)
    finish()
    expect(isCurrentOrphanRemovalListing(during)).toBe(false)
    expect(isCurrentOrphanRemovalListing(captureOrphanRemovalListingToken('repo', 'local'))).toBe(
      true
    )
  })

  it('does not publish a listing that was already in flight when orphan cleanup completed', async () => {
    const repoId = 'missing-repo'
    let resolveScan!: (result: HostQualifiedDetectedWorktreeResult) => void
    const listDetected = vi.fn(
      (args: ListDetectedWorktreesArgs) =>
        new Promise<HostQualifiedDetectedWorktreeResult>((resolve) => {
          resolveScan = (value) => resolve({ ...value, providerRequestId: args.providerRequestId })
        })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test exercises only repo removal and local worktree listing APIs.
    globalThis.window = {
      api: {
        worktrees: { listDetected, cancelListDetected: vi.fn(async () => undefined) },
        repos: { removeForHost: vi.fn(async () => undefined) }
      }
    } as unknown as Window & typeof globalThis

    const store = createTestStore()
    seedStore(store, { filterRepoIds: [repoId] })
    const listing = store.getState().fetchWorktrees(repoId, { suppressRemoteLineageRefresh: true })
    expect(listDetected).toHaveBeenCalledOnce()

    await removeOrphanProjectState(store.setState, store.getState, repoId, 'local')
    resolveScan({
      providerRequestId: listDetected.mock.calls[0]![0].providerRequestId,
      status: 'complete',
      repoId,
      authority: { kind: 'local', executionHostId: 'local' },
      result: {
        repoId,
        authoritative: true,
        source: 'git',
        catalogVersion: { epoch: 'remove-race', sequence: 1 },
        worktrees: []
      }
    })

    expect(await listing).toBe(false)
    expect(store.getState().worktreesByRepo[repoId]).toBeUndefined()
    expect(store.getState().detectedWorktreesByRepo[repoId]).toBeUndefined()
  })
})
