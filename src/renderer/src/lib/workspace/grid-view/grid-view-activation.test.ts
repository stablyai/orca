import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  activateNeighbourOfEmptiedCell,
  focusGridCell,
  removeGridCell
} from './grid-view-activation'
import { gridViewStore, setGridViewColumns } from './grid-view-store'
import { landOnEmptiedWorktree } from '@/store/slices/tabs/tabs-empty-workspace'
import { CLOSED } from './grid-view-core-store'

// Workspaces whose open is refused (blocked folder path, host offline); the rest open and become active.
const refused = new Set<string>()
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspaceWithOutcome: (workspaceId: string) => {
    if (refused.has(workspaceId)) {
      return { refused: 'blocked' }
    }
    useAppStore.setState({ activeWorktreeId: workspaceId })
    return { activated: true }
  }
}))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  resumeEphemeralVmWorkspace: async () => {}
}))

beforeEach(() => {
  refused.clear()
  useAppStore.setState({ activeWorktreeId: 'a', activeView: 'terminal' })
  setGridViewColumns([['a', 'b'], ['c']])
})

it('enters focus mode only for a cell that opens', () => {
  refused.add('b')
  focusGridCell('b')
  expect(gridViewStore.getState().focused).toBe(false)
  expect(useAppStore.getState().activeWorktreeId).toBe('a')
  focusGridCell('c')
  expect(gridViewStore.getState().focused).toBe(true)
  expect(useAppStore.getState().activeWorktreeId).toBe('c')
})

it('hands the active cell over to the next cell that opens when it is removed', () => {
  refused.add('b')
  removeGridCell('a')
  expect(useAppStore.getState().activeWorktreeId).toBe('c')
  expect(gridViewStore.getState().columns).toEqual([['b'], ['c']])
})

it('reports no handover for an emptied cell when no other cell opens', () => {
  refused.add('b')
  refused.add('c')
  expect(activateNeighbourOfEmptiedCell('a')).toBe(false)
  refused.delete('c')
  expect(activateNeighbourOfEmptiedCell('a')).toBe(true)
  expect(useAppStore.getState().activeWorktreeId).toBe('c')
})

it('hands an emptied cell over once main has dropped its last tab', () => {
  // Main owns the layout: the close's own reaction ran while the tab was still drawn, so the landing does it.
  const set = (update: (state: ReturnType<typeof useAppStore.getState>) => object): void =>
    useAppStore.setState(update(useAppStore.getState()))
  expect(landOnEmptiedWorktree(set, useAppStore.getState, 'a')).toBe(true)
  expect(useAppStore.getState().activeWorktreeId).toBe('b')
  expect(gridViewStore.getState().columns).toEqual([['a', 'b'], ['c']])
})

// Shared-worker files keep module state: leave the grid closed for the next file.
afterEach(() => {
  gridViewStore.setState(CLOSED, true)
})
