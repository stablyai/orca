import { describe, expect, it } from 'vitest'
import { makeUnifiedTab } from '../../tabs/tab-group.test-fixture'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import type { OpenFile } from '../types/open-file'

const worktreeId = 'wt-1'
const note: OpenFile = {
  id: 'untitled',
  worktreeId,
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  language: 'markdown',
  mode: 'edit',
  isUntitled: true,
  isDirty: false
}

function storeWithNote() {
  const store = createEditorTabsStore()
  store.setState({
    openFiles: [note],
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'note-tab',
          entityId: note.id,
          contentType: 'editor',
          worktreeId,
          groupId: 'group'
        })
      ]
    }
  })
  return store
}

describe('closing a file-backed untitled note', () => {
  it.each(['file', 'all', 'tab'])('keeps the note reopenable through %s close', (mode) => {
    const store = storeWithNote()
    if (mode === 'tab') {
      store.getState().closeUnifiedTab('note-tab')
    } else if (mode === 'all') {
      store.getState().closeAllFiles()
    } else {
      store.getState().closeFile(note.id)
    }
    const closed = store.getState()
    expect(closed.openFiles).toEqual([])
    expect(closed.recentlyClosedEditorTabsByWorktree[worktreeId]).toMatchObject([
      { reopenId: note.id, filePath: note.filePath }
    ])
    expect(closed.recentlyClosedTabKindsByWorktree[worktreeId]).toEqual(['editor'])
    expect(closed.reopenClosedEditorTab(worktreeId)).toBe(true)
    expect(store.getState().openFiles).toContainEqual(
      expect.objectContaining({ filePath: note.filePath })
    )
  })

  it('honors history suppression on a single close', () => {
    const store = storeWithNote()
    store.getState().closeFile(note.id, { captureRecentlyClosed: false })
    const closed = store.getState()
    expect(closed.openFiles).toEqual([])
    expect(closed.recentlyClosedEditorTabsByWorktree).toEqual({})
  })
})
