import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { removeWorkspaceFromGridViewKeepingFocus } from './workspace-grid-view-actions'

type MockGridViewState = {
  activeWorktreeId: string | null
  workspaceGridViewMemberIds: readonly string[]
  workspaceGridViewHostIdById: Readonly<Record<string, string>>
  folderWorkspaces: readonly { id: string }[]
  getKnownWorktreeById: (id: string) => { id: string } | undefined
  removeWorkspaceFromGridView: (id: string) => void
}

const mocks = vi.hoisted(() => ({
  activate: vi.fn(),
  knownWorktreeIds: new Set<string>(),
  // Known members whose activation is refused, e.g. a blocked folder path.
  refusingIds: new Set<string>(),
  // Checkouts still being created: activation opens their progress but leaves focus where it was.
  creatingIds: new Set<string>(),
  // Members whose pinned host no longer lists them; only an unqualified activation finds a copy.
  pinnedMissingIds: new Set<string>(),
  // Members another window owns: activation asks that window to show them instead.
  otherWindowIds: new Set<string>()
}))

vi.mock('@/store/slices/workspace-grid-view/workspace-grid-view', () => ({
  isKnownGridViewWorkspace: (_state: unknown, id: string) => mocks.knownWorktreeIds.has(id)
}))
vi.mock('../activation/worktree-activation', () => ({
  activateAndRevealWorkspaceWithOutcome: mocks.activate
}))
vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  const { removeWorkspaceGridViewMember } = await import('./workspace-grid-view-membership')
  return {
    useAppStore: create<MockGridViewState>((set, get) => ({
      activeWorktreeId: null,
      workspaceGridViewMemberIds: [],
      workspaceGridViewHostIdById: {},
      folderWorkspaces: [],
      getKnownWorktreeById: (id) => (mocks.knownWorktreeIds.has(id) ? { id } : undefined),
      removeWorkspaceFromGridView: (id) =>
        set({
          workspaceGridViewMemberIds: removeWorkspaceGridViewMember(
            get().workspaceGridViewMemberIds,
            id
          )
        })
    }))
  }
})

describe('removeWorkspaceFromGridViewKeepingFocus', () => {
  beforeEach(() => {
    mocks.activate.mockReset()
    mocks.activate.mockImplementation((id: string, opts?: { executionHostId?: string }) => {
      if (opts?.executionHostId && mocks.pinnedMissingIds.has(id)) {
        return { refused: { reason: 'workspace-missing', failureNotified: false } }
      }
      if (mocks.otherWindowIds.has(id)) {
        return { refused: { reason: 'owned-by-other-window', failureNotified: true } }
      }
      if (mocks.refusingIds.has(id)) {
        return { refused: { reason: 'path-blocked', failureNotified: true } }
      }
      if (!mocks.creatingIds.has(id)) {
        useAppStore.setState({ activeWorktreeId: id })
      }
      return { opened: { primaryTabId: null } }
    })
    mocks.knownWorktreeIds.clear()
    mocks.refusingIds.clear()
    mocks.creatingIds.clear()
    mocks.pinnedMissingIds.clear()
    mocks.otherWindowIds.clear()
  })

  it('moves focus past a member that no longer resolves', () => {
    for (const id of ['a', 'c', 'd']) {
      mocks.knownWorktreeIds.add(id)
    }
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'gone', 'c', 'd']
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate).toHaveBeenCalledWith('c')
    expect(useAppStore.getState().workspaceGridViewMemberIds).toEqual(['gone', 'c', 'd'])
  })

  it('leaves focus where it is when no other member resolves', () => {
    mocks.knownWorktreeIds.add('a')
    useAppStore.setState({ activeWorktreeId: 'a', workspaceGridViewMemberIds: ['a', 'gone'] })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate).not.toHaveBeenCalled()
    expect(useAppStore.getState().workspaceGridViewMemberIds).toEqual([])
  })

  it('hands focus to the next member when one refuses to open', () => {
    for (const id of ['a', 'blocked', 'c']) {
      mocks.knownWorktreeIds.add(id)
    }
    mocks.refusingIds.add('blocked')
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'blocked', 'c']
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate.mock.calls.map(([id]) => id)).toEqual(['blocked', 'c'])
  })

  it('keeps looking when a member opens creation progress instead of becoming active', () => {
    for (const id of ['a', 'creating', 'c', 'd']) {
      mocks.knownWorktreeIds.add(id)
    }
    mocks.creatingIds.add('creating')
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'creating', 'c', 'd']
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate.mock.calls.map(([id]) => id)).toEqual(['creating', 'c'])
    expect(useAppStore.getState().activeWorktreeId).toBe('c')
  })

  it("never hands focus to another host's copy when a member's pinned host dropped it", () => {
    for (const id of ['a', 'pinned', 'c']) {
      mocks.knownWorktreeIds.add(id)
    }
    mocks.pinnedMissingIds.add('pinned')
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'pinned', 'c'],
      workspaceGridViewHostIdById: { pinned: 'runtime:b' }
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate.mock.calls).toEqual([['pinned', { executionHostId: 'runtime:b' }], ['c']])
    expect(useAppStore.getState().activeWorktreeId).toBe('c')
  })

  it('skips a folder member without a pinned host, whose only copy may be another host', () => {
    for (const id of ['a', 'folder:unpinned', 'folder:pinned']) {
      mocks.knownWorktreeIds.add(id)
    }
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'folder:unpinned', 'folder:pinned'],
      workspaceGridViewHostIdById: { 'folder:pinned': 'local' }
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate.mock.calls).toEqual([['folder:pinned', { executionHostId: 'local' }]])
  })

  it('stops once another window was asked to show a member', () => {
    for (const id of ['a', 'elsewhere', 'c']) {
      mocks.knownWorktreeIds.add(id)
    }
    mocks.otherWindowIds.add('elsewhere')
    useAppStore.setState({
      activeWorktreeId: 'a',
      workspaceGridViewMemberIds: ['a', 'elsewhere', 'c']
    })

    removeWorkspaceFromGridViewKeepingFocus('a')

    expect(mocks.activate.mock.calls.map(([id]) => id)).toEqual(['elsewhere'])
  })
})
