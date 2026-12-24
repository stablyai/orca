import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import {
  loadSessionCommitDrafts,
  saveSessionCommitDrafts
} from '@/lib/source-control/drafts/source-control-commit-draft-session'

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

  it('keeps the row without teardown or refresh when a replacement checkout occupies the path, while normal success tears down', async () => {
    const replacement = setupWorktreeRemovalStore(async () => ({ replacementCheckoutAtPath: true }))

    const replacementResult = await replacement.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, true)

    expect(replacementResult).toEqual({ ok: true, replacementCheckoutAtPath: true })
    expect(replacement.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(1)
    expect(replacement.store.getState().tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
    expect(replacement.store.getState().deleteStateByWorktreeId).toEqual({})
    expect(loadSessionCommitDrafts()[WORKTREE_ID]).toBe('wip commit draft')
    expect(replacement.deleteManagedBrowserSessionProfile).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeBrowsers).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeTerminals).not.toHaveBeenCalled()
    expect(replacement.fetchWorktrees).not.toHaveBeenCalled()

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

  it('records the distro an offline-bridge refusal names so the toast can offer Remove from Orca', async () => {
    const { store } = setupWorktreeRemovalStore(async () => {
      throw new Error(
        "Error invoking remote method 'worktrees:remove': Error: WSL_BRIDGE_OFFLINE 'Ubuntu': projects in this WSL distro opened from Windows are offline. Move them to the Ubuntu host, or remove them from Orca."
      )
    })

    const result = await store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local' }, false)

    expect(result.ok).toBe(false)
    expect(store.getState().deleteStateByWorktreeId[`local|${WORKTREE_ID}`]?.wslOfflineDistro).toBe(
      'Ubuntu'
    )
  })
})
