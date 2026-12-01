import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import {
  loadSessionCommitDrafts,
  saveSessionCommitDrafts
} from '@/lib/source-control/drafts/source-control-commit-draft-session'
import { isStaleWorktreeCatalogPublication } from '../listing/worktree-catalog-version-state'

const REPO_ID = 'repo-1'
const WORKTREE_PATH = '/tmp/repo-1-feature'
const WORKTREE_ID = `${REPO_ID}::${WORKTREE_PATH}`

function setupWorktreeRemovalStore(removeImpl: () => Promise<RemoveWorktreeResult>) {
  const fetchWorktrees = vi.fn().mockResolvedValue(true)
  const deleteManagedBrowserSessionProfile = vi.fn().mockResolvedValue(undefined)
  const shutdownWorktreeBrowsers = vi.fn().mockResolvedValue(undefined)
  const shutdownWorktreeTerminals = vi.fn().mockResolvedValue(undefined)

  Object.defineProperty(globalThis, 'window', {
    value: {
      api: {
        worktrees: {
          remove: vi.fn(removeImpl)
        },
        hooks: {
          getTrust: vi.fn().mockResolvedValue({ trusted: true, hooks: null })
        },
        ephemeralVm: {
          listRuntimes: vi.fn().mockResolvedValue([])
        }
      }
    },
    configurable: true,
    writable: true
  })

  const store = createTestStore()
  const worktree = {
    id: WORKTREE_ID,
    repoId: REPO_ID,
    path: WORKTREE_PATH,
    head: 'abc123',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: 'feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: 'local' as const
  }
  const tab = makeTab({ id: 'tab-1', worktreeId: WORKTREE_ID })

  seedStore(store, {
    repos: [
      {
        id: REPO_ID,
        path: '/tmp/repo-1',
        displayName: 'repo-1',
        badgeColor: '#000',
        addedAt: 0
      }
    ],
    worktreesByRepo: { [REPO_ID]: [worktree] },
    tabsByWorktree: { [WORKTREE_ID]: [tab] },
    activeWorktreeId: WORKTREE_ID,
    fetchWorktrees,
    deleteManagedBrowserSessionProfile,
    shutdownWorktreeBrowsers,
    shutdownWorktreeTerminals
  })
  saveSessionCommitDrafts({ [WORKTREE_ID]: 'wip commit draft' })

  return {
    store,
    fetchWorktrees,
    deleteManagedBrowserSessionProfile,
    shutdownWorktreeBrowsers,
    shutdownWorktreeTerminals
  }
}

describe('removeWorktree replacement checkout outcome', () => {
  beforeEach(() => {
    saveSessionCommitDrafts({})
    vi.clearAllMocks()
  })

  it('skips teardown and refreshes worktrees when a replacement checkout occupies the path, while normal success tears down', async () => {
    const replacement = setupWorktreeRemovalStore(async () => ({
      replacementCheckoutAtPath: true,
      catalogVersion: { epoch: 'host-1', sequence: 5 }
    }))

    const replacementResult = await replacement.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, true)

    expect(replacementResult).toEqual({ ok: true, replacementCheckoutAtPath: true })
    expect(replacement.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(1)
    expect(replacement.store.getState().tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
    expect(replacement.store.getState().deleteStateByWorktreeId).toEqual({})
    expect(
      isStaleWorktreeCatalogPublication(replacement.store.getState(), REPO_ID, 'local', {
        epoch: 'host-1',
        sequence: 4
      })
    ).toBe(true)
    expect(loadSessionCommitDrafts()[WORKTREE_ID]).toBe('wip commit draft')
    expect(replacement.deleteManagedBrowserSessionProfile).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeBrowsers).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeTerminals).not.toHaveBeenCalled()
    expect(replacement.fetchWorktrees).toHaveBeenCalledWith(REPO_ID, {
      executionHostId: 'local',
      suppressRemoteLineageRefresh: true
    })

    const normal = setupWorktreeRemovalStore(async () => ({}))

    const normalResult = await normal.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, true)

    expect(normalResult).toEqual({ ok: true })
    expect(normal.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(0)
    expect(normal.store.getState().tabsByWorktree[WORKTREE_ID]).toBeUndefined()
    expect(loadSessionCommitDrafts()[WORKTREE_ID]).toBeUndefined()
    expect(normal.deleteManagedBrowserSessionProfile).toHaveBeenCalledWith({
      kind: 'worktree',
      id: WORKTREE_ID
    })
    expect(normal.shutdownWorktreeBrowsers).toHaveBeenCalledTimes(1)
    expect(normal.shutdownWorktreeTerminals).toHaveBeenCalledTimes(1)
    expect(normal.fetchWorktrees).not.toHaveBeenCalled()
  })

  it('coalesces overlapping replacement refreshes per repo and host with one trailing pass', async () => {
    let resolveFirst!: (value: boolean) => void
    let callCount = 0
    const { store } = setupWorktreeRemovalStore(async () => ({
      replacementCheckoutAtPath: true
    }))
    const fetchWorktrees = vi.fn().mockImplementation(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<boolean>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve(true)
    })
    seedStore(store, { fetchWorktrees })

    await Promise.all(
      Array.from({ length: 10 }, () =>
        store.getState().removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, true)
      )
    )
    expect(fetchWorktrees).toHaveBeenCalledTimes(1)

    resolveFirst(true)
    await Promise.resolve()
    await Promise.resolve()

    expect(fetchWorktrees).toHaveBeenCalledTimes(2)
  })
})
