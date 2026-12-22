import { expect, it } from 'vitest'
import { makeUnifiedTab } from '../../tabs/tab-group.test-fixture'
import { createEditorStore } from '../editor-slice-test-harness'
import { makeOpenFile } from '../types/open-file.test-fixture'

it.each([undefined, 'editor-a'])(
  'leaves Changes only for the reveal target (%s)',
  (viewStateId) => {
    const store = createEditorStore()
    const worktreeId = 'wt-1'
    const file = makeOpenFile({ id: '/repo/a.ts', worktreeId })
    const otherFile = makeOpenFile({ id: '/repo/b.ts', worktreeId })
    store.setState({
      openFiles: [file, otherFile],
      unifiedTabsByWorktree: {
        [worktreeId]: [
          makeUnifiedTab({
            id: 'editor-a',
            entityId: file.id,
            worktreeId,
            groupId: 'group-1',
            contentType: 'editor'
          })
        ]
      }
    })
    const { setEditorViewMode, setPendingEditorReveal } = store.getState()
    setEditorViewMode(file.id, 'changes')
    setEditorViewMode(otherFile.id, 'changes')
    const originalModes = store.getState().editorViewMode
    const reveal = { fileId: file.id, filePath: file.filePath, line: 80, column: 7, matchLength: 8 }

    const mirrorReveal = { ...reveal, viewStateId: 'conflict-review:working' }
    setPendingEditorReveal(mirrorReveal)
    expect(store.getState().pendingEditorReveal).toBe(mirrorReveal)
    expect(store.getState().editorViewMode).toBe(originalModes)

    setPendingEditorReveal(null)
    expect(store.getState().pendingEditorReveal).toBeNull()
    expect(store.getState().editorViewMode).toBe(originalModes)

    const editorReveal = { ...reveal, viewStateId }
    setPendingEditorReveal(editorReveal)
    expect(store.getState().pendingEditorReveal).toBe(editorReveal)
    expect(store.getState().editorViewMode).toEqual({ '/repo/b.ts': 'changes' })
  }
)
