import { describe, expect, it } from 'vitest'
import { filterThreadsByWindow } from './filter-threads-by-window'

type FakeThread = {
  id: string
  projectId: string
  worktreeId: string
}

const THREADS: FakeThread[] = [
  { id: 't1', projectId: 'repo-a', worktreeId: 'wt-a1' },
  { id: 't2', projectId: 'repo-a', worktreeId: 'wt-a2' },
  { id: 't3', projectId: 'repo-b', worktreeId: 'wt-b1' }
]

describe('filterThreadsByWindow', () => {
  it('shows only threads from the secondary window workspaces even within the same project', () => {
    const result = filterThreadsByWindow(THREADS, {
      kind: 'secondary',
      windowWorktreeIds: new Set(['wt-a2'])
    })

    expect(result.map((thread) => thread.id)).toEqual(['t2'])
  })

  it('keeps all threads in the main window when hideOtherWindows is false', () => {
    const result = filterThreadsByWindow(THREADS, {
      kind: 'main',
      otherWindowWorktreeIds: new Set(['wt-a2']),
      hideOtherWindows: false
    })

    expect(result.map((thread) => thread.id)).toEqual(['t1', 't2', 't3'])
  })

  it('hides threads from workspaces open in other windows when hideOtherWindows is true', () => {
    const result = filterThreadsByWindow(THREADS, {
      kind: 'main',
      otherWindowWorktreeIds: new Set(['wt-a2']),
      hideOtherWindows: true
    })

    expect(result.map((thread) => thread.id)).toEqual(['t1', 't3'])
  })

  it('returns all threads in the main window when no other windows hold workspaces', () => {
    const result = filterThreadsByWindow(THREADS, {
      kind: 'main',
      otherWindowWorktreeIds: new Set(),
      hideOtherWindows: true
    })

    expect(result.map((thread) => thread.id)).toEqual(['t1', 't2', 't3'])
  })

  it('updates cleanly when a workspace moves back to the main window', () => {
    const movedBack = filterThreadsByWindow(THREADS, {
      kind: 'main',
      otherWindowWorktreeIds: new Set(),
      hideOtherWindows: true
    })
    const emptySecondary = filterThreadsByWindow(THREADS, {
      kind: 'secondary',
      windowWorktreeIds: new Set()
    })

    expect(movedBack.map((thread) => thread.id)).toEqual(['t1', 't2', 't3'])
    expect(emptySecondary).toEqual([])
  })
})
