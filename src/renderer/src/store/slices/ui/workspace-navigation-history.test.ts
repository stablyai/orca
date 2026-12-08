// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeFolderWorkspace } from '../../folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import {
  appendHistoryEntry,
  rewindHistoryIndexPastView,
  setWorktreeNavActivator,
  setWorktreeNavViewActivator,
  type WorktreeNavHistoryEntry
} from './workspace-navigation-history'

const REPO = 'repo-1'
const WT = `${REPO}::/tmp/wt`
const BOT = 'folder:bot-home'
const OTHER = 'folder:other'

function historyStore(entries: WorktreeNavHistoryEntry[] = [], stubActivateTab = true) {
  const activateTab = vi.fn<AppState['activateTab']>()
  const store = createTestStore()
  store.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-home' }),
      makeFolderWorkspace({ id: 'other' })
    ],
    worktreesByRepo: { [REPO]: [makeWorktree({ id: WT, repoId: REPO })] },
    ...(stubActivateTab ? { activateTab } : {}),
    worktreeNavHistory: entries,
    worktreeNavHistoryIndex: entries.length - 1
  })
  return { store, activateTab }
}

describe('app navigation history', () => {
  afterEach(() => {
    setWorktreeNavActivator(null)
    setWorktreeNavViewActivator(null)
  })

  it('records Settings panes once each and rewinds past all of them on close', () => {
    let s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } = {
      worktreeNavHistory: [OTHER],
      worktreeNavHistoryIndex: 0
    }
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'general' })
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'general' })
    s = appendHistoryEntry(s, { kind: 'settings', sectionId: 'appearance' })
    expect(s.worktreeNavHistory).toEqual([
      OTHER,
      { kind: 'settings', sectionId: 'general' },
      { kind: 'settings', sectionId: 'appearance' }
    ])
    const { store } = historyStore(s.worktreeNavHistory)
    expect(rewindHistoryIndexPastView(store.getState(), 'settings')).toBe(0)
  })

  it('replays workspace-tab entries across regular and folder workspaces, skipping removed ones', () => {
    const { store, activateTab } = historyStore([
      { kind: 'workspace-tab', worktreeId: WT, tabId: 'term-1' },
      { kind: 'workspace-tab', worktreeId: WT, tabId: 'browser-1' },
      { kind: 'workspace-tab', worktreeId: BOT, tabId: 'chat-1' },
      { kind: 'workspace-tab', worktreeId: 'folder:deleted', tabId: 'chat-2' },
      { kind: 'settings', sectionId: 'appearance' }
    ])
    const activate = vi.fn(() => true)
    const activateView = vi.fn()
    setWorktreeNavActivator(activate)
    setWorktreeNavViewActivator(activateView)

    store.getState().goBackWorktree()
    expect(activate).toHaveBeenLastCalledWith(BOT)
    expect(activateTab).toHaveBeenLastCalledWith('chat-1', { worktreeId: BOT })
    store.getState().goBackWorktree()
    expect(activate).toHaveBeenLastCalledWith(WT)
    expect(activateTab).toHaveBeenLastCalledWith('browser-1', { worktreeId: WT })
    store.getState().goBackWorktree()
    expect(activateTab).toHaveBeenLastCalledWith('term-1', { worktreeId: WT })
    store.getState().goForwardWorktree()
    store.getState().goForwardWorktree()
    store.getState().goForwardWorktree()
    expect(activateView).toHaveBeenLastCalledWith({ kind: 'settings', sectionId: 'appearance' })
    expect(store.getState().worktreeNavHistoryIndex).toBe(4)
  })
})
