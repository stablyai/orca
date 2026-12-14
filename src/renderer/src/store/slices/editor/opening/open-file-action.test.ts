import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => vi.unstubAllGlobals())

it('keeps one tab for a local Windows file spelled with either slash, and distinct names apart', () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
  const store = createEditorTabsStore()
  const open = (filePath: string) =>
    store.getState().openFile({
      filePath,
      relativePath: filePath.slice(8),
      worktreeId: 'wt-1',
      language: 'typescript',
      mode: 'edit'
    })

  // The file explorer keeps a picked folder's `C:\` spelling; terminal links open `C:/`.
  const explorerId = open('C:\\repo\\src\\app.ts')
  expect(open('C:/repo/src/app.ts')).toBe(explorerId)
  expect(open('c:/repo/src/app.ts')).toBe(explorerId)
  // A case-sensitive folder can hold both names, and NTFS keeps NFC and NFD names apart.
  open('C:/repo/src/App.ts')
  open('C:/repo/src/caf\u00e9.ts')
  open('C:/repo/src/cafe\u0301.ts')

  expect(store.getState().openFiles.map((file) => file.filePath)).toEqual([
    'C:\\repo\\src\\app.ts',
    'C:/repo/src/App.ts',
    'C:/repo/src/caf\u00e9.ts',
    'C:/repo/src/cafe\u0301.ts'
  ])
})
