import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { defaultFileSearchState } from '../editor/search/file-search-state'
import { resolveActivatedWorktreeSurface } from '../worktrees/session/active-worktree-surface'

const PRIOR = 'folder:bot-home'

function pending(patch: Partial<AppState['pendingWorktreeCreations'][string]> = {}) {
  return { c1: makePendingWorktreeCreation(patch) }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: PRIOR,
    rightSidebarExplorerView: 'files',
    rightSidebarExplorerViewByWorktree: { [PRIOR]: 'files' },
    fileSearchStateByWorktree: { [PRIOR]: { ...defaultFileSearchState(), query: 'saved' } }
  })
})

function startCreation(patch?: Parameters<typeof pending>[0]): void {
  useAppStore.setState({ activePendingCreationId: 'c1', pendingWorktreeCreations: pending(patch) })
}

function priorMemory() {
  const s = useAppStore.getState()
  return { views: s.rightSidebarExplorerViewByWorktree, search: s.fileSearchStateByWorktree }
}

describe('Files and Search picks while a workspace is created', () => {
  it.each([
    ['Files', () => useAppStore.getState().showRightSidebarFiles(), 'files'],
    ['Search', () => useAppStore.getState().showRightSidebarSearch({ query: 'typed' }), 'search'],
    ['Search view', () => useAppStore.getState().setRightSidebarExplorerView('search'), 'search']
  ] as const)('%s changes only the global panel, never the prior workspace', (_, pick, view) => {
    useAppStore.setState({ rightSidebarExplorerView: view === 'files' ? 'search' : 'files' })
    startCreation()
    const before = priorMemory()
    const routeRequestId = useAppStore.getState().rightSidebarRouteRequestId

    pick()

    const s = useAppStore.getState()
    expect(s.rightSidebarExplorerView).toBe(view)
    expect(s.rightSidebarRouteRequestId).toBe(routeRequestId + 1)
    // Same references: nothing copied or rewritten, and no null or empty key.
    expect(s.rightSidebarExplorerViewByWorktree).toBe(before.views)
    expect(s.fileSearchStateByWorktree).toBe(before.search)
    expect(Object.keys(s.rightSidebarExplorerViewByWorktree)).toEqual([PRIOR])
    expect(s.fileSearchStateByWorktree[PRIOR]?.query).toBe('saved')
  })

  it('also leaves the prior workspace alone while a selected creation shows its error', () => {
    startCreation({ status: 'error', loaderVisible: false })
    const before = priorMemory()
    useAppStore.getState().showRightSidebarSearch({ query: 'typed' })
    expect(priorMemory()).toEqual(before)
    expect(useAppStore.getState().fileSearchStateByWorktree).toBe(before.search)
  })

  it('keeps the pending pick global after cancel; only a later pick writes the workspace', () => {
    startCreation()
    useAppStore.getState().showRightSidebarSearch()
    const before = priorMemory()

    // What removePendingWorktreeCreation leaves for a cancelled, selected creation.
    useAppStore.setState({ activePendingCreationId: null, pendingWorktreeCreations: {} })

    let s = useAppStore.getState()
    expect(s.activeWorktreeId).toBe(PRIOR)
    // The deliberate pick stays shown; the saved maps are untouched until the next activation or pick.
    expect(s.rightSidebarExplorerView).toBe('search')
    expect(s.rightSidebarExplorerViewByWorktree).toBe(before.views)
    expect(s.fileSearchStateByWorktree).toBe(before.search)
    // Reactivating the workspace puts back its saved view, not the pending pick.
    expect(
      resolveActivatedWorktreeSurface(s, PRIOR, undefined, null).restoredRightSidebarExplorerView
    ).toBe('files')

    // A deliberate pick after cancel belongs to the workspace again.
    useAppStore.getState().setRightSidebarExplorerView('search')
    s = useAppStore.getState()
    expect(s.rightSidebarExplorerViewByWorktree[PRIOR]).toBe('search')
  })

  it('still remembers each workspace pick outside creation', () => {
    useAppStore.getState().showRightSidebarSearch({ query: 'typed' })
    const s = useAppStore.getState()
    expect(s.rightSidebarExplorerViewByWorktree[PRIOR]).toBe('search')
    expect(s.fileSearchStateByWorktree[PRIOR]?.query).toBe('typed')
  })

  it('drops a direct reveal while the closed sidebar belongs to a selected creation error', () => {
    useAppStore.getState().showRightSidebarSearch({ query: 'saved search' })
    useAppStore.getState().setRightSidebarOpen(false)
    startCreation({ status: 'error', loaderVisible: false })
    const before = useAppStore.getState()

    before.revealInExplorer(PRIOR, '/workspaces/bot-home/src')

    expect(useAppStore.getState()).toBe(before)
    expect(before.pendingExplorerReveal).toBeNull()
  })

  it('retains an explicit latent reveal for a different workspace outside visible creation', () => {
    const other = 'folder:other'
    const filePath = '/workspaces/bot-home/src'
    useAppStore.getState().showRightSidebarSearch({ query: 'saved search' })
    useAppStore.getState().setActiveWorktree(other)
    startCreation({ loaderVisible: false })

    useAppStore.getState().revealInExplorer(PRIOR, filePath)
    expect(useAppStore.getState().activeWorktreeId).toBe(other)
    expect(useAppStore.getState().pendingExplorerReveal).toMatchObject({
      worktreeId: PRIOR,
      filePath
    })

    useAppStore.getState().setActiveWorktree(PRIOR)
    const s = useAppStore.getState()
    expect(s.rightSidebarExplorerView).toBe('files')
    expect(s.rightSidebarExplorerViewByWorktree[PRIOR]).toBe('files')
    expect(s.fileSearchStateByWorktree[PRIOR]?.query).toBe('saved search')
    expect(s.pendingExplorerReveal).toMatchObject({ worktreeId: PRIOR, filePath })
  })
})
