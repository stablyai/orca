import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import {
  clearCommitDraft,
  readCommitDraft,
  saveCommitDraft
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
  saveCommitDraft(WORKTREE_ID, 'wip commit draft')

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
    clearCommitDraft(WORKTREE_ID)
    vi.clearAllMocks()
  })

  it('keeps the row without teardown or refresh when a replacement checkout occupies the path, while normal success tears down', async () => {
    const replacement = setupWorktreeRemovalStore(async () => ({ replacementCheckoutAtPath: true }))

    const replacementResult = await replacement.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local', checkoutId: null }, true)

    expect(replacementResult).toEqual({ ok: true, replacementCheckoutAtPath: true })
    expect(replacement.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(1)
    expect(replacement.store.getState().tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
    expect(replacement.store.getState().deleteStateByWorktreeId).toEqual({})
    expect(readCommitDraft(WORKTREE_ID)).toBe('wip commit draft')
    expect(replacement.deleteManagedBrowserSessionProfile).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeBrowsers).not.toHaveBeenCalled()
    expect(replacement.shutdownWorktreeTerminals).not.toHaveBeenCalled()
    expect(replacement.fetchWorktrees).not.toHaveBeenCalled()

    const normal = setupWorktreeRemovalStore(async () => ({}))

    const normalResult = await normal.store
      .getState()
      .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local', checkoutId: null }, true)

    expect(normalResult).toEqual({ ok: true })
    expect(normal.store.getState().worktreesByRepo[REPO_ID]).toHaveLength(0)
    expect(normal.store.getState().tabsByWorktree[WORKTREE_ID]).toBeUndefined()
    expect(readCommitDraft(WORKTREE_ID)).toBe('')
    expect(normal.deleteManagedBrowserSessionProfile).toHaveBeenCalledWith({
      kind: 'worktree',
      id: WORKTREE_ID
    })
    expect(normal.shutdownWorktreeBrowsers).toHaveBeenCalledTimes(1)
    expect(normal.shutdownWorktreeTerminals).toHaveBeenCalledTimes(1)
    expect(normal.fetchWorktrees).not.toHaveBeenCalled()
  })
})

it('never force-deletes a checkout that replaced the confirmed one while the archive question was open', async () => {
  const { store } = setupWorktreeRemovalStore(async () => ({}))
  window.api.hooks.check = vi.fn().mockResolvedValue({
    status: 'ok',
    hasHooks: true,
    hooks: { scripts: { archive: 'sh archive.sh' } },
    mayNeedUpdate: false
  })
  const copy = (instanceId: string) =>
    makeWorktree({
      id: WORKTREE_ID,
      repoId: REPO_ID,
      path: WORKTREE_PATH,
      hostId: 'local',
      instanceId
    })
  store.setState({
    worktreesByRepo: { [REPO_ID]: [copy('copy-a')] },
    openModal: (_modal, data) => {
      store.setState({ worktreesByRepo: { [REPO_ID]: [copy('copy-b')] } })
      if (typeof data?.onResolve === 'function') {
        data.onResolve('run')
      }
    }
  })

  const result = await store
    .getState()
    .removeWorktree({ id: WORKTREE_ID, executionHostId: 'local', checkoutId: null }, true)

  expect(result.ok).toBe(false)
  expect(window.api.worktrees.remove).not.toHaveBeenCalled()
  expect(store.getState().worktreesByRepo[REPO_ID][0].instanceId).toBe('copy-b')
})
