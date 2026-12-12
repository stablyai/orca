import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'

it('drops a heading anchor armed by an earlier link open so a later open does not jump', () => {
  const store = createEditorTabsStore()
  store.setState({ pendingMarkdownAnchor: { fileId: '/repo/docs/guide.md', anchor: 'install' } })

  store.getState().openFile({
    filePath: '/repo/docs/guide.md',
    relativePath: 'docs/guide.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    mode: 'edit'
  })

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual(['/repo/docs/guide.md'])
  expect(store.getState().pendingMarkdownAnchor).toBeNull()
})
