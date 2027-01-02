// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { FileContent } from '../loading/editor-panel-content-types'
import { applyEditorFileLoadFailure } from './editor-deleted-file-reload'

const message = "ENOENT: no such file or directory, open '/repo/a.ts'"
const failure: FileContent = { content: '', isBinary: false, loadError: message }

const logSnapshot: FileContent = {
  content: 'complete line\n',
  isBinary: false,
  contentByteLength: 14
}
const draftOnly: FileContent = { content: '', isBinary: false, isStale: true }

it.each<{
  name: string
  before: Record<string, FileContent>
  draft?: string
  expected: FileContent
}>([
  {
    name: 'keeps the saved text under a draft',
    before: { a: { content: 'saved', isBinary: false, isStale: true } },
    draft: 'saved and typed',
    expected: { content: 'saved', isBinary: false, isStale: true }
  },
  {
    name: 'shows a draft after a relaunch',
    before: {},
    draft: 'saved and typed',
    expected: draftOnly
  },
  {
    name: 'shows a draft over a previous read error',
    before: { a: failure },
    draft: 'saved and typed',
    expected: draftOnly
  },
  {
    name: 'shows the read error for a clean converted log',
    before: { a: logSnapshot },
    expected: failure
  },
  {
    name: 'keeps the shared draft editable for a converted log',
    before: { a: logSnapshot },
    draft: 'saved and typed',
    expected: draftOnly
  }
])('$name', ({ before, draft, expected }) => {
  useAppStore.setState({ openFiles: [], editorDrafts: {} })
  useAppStore.setState({
    openFiles: [
      {
        id: 'a',
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: draft !== undefined,
        mode: 'edit',
        lastKnownDiskSignature: 'previous read'
      }
    ],
    editorDrafts: draft === undefined ? {} : { a: draft }
  })

  let contents = before
  applyEditorFileLoadFailure({
    error: new Error(message),
    fileId: 'a',
    filePath: '/repo/a.ts',
    tabs: useAppStore.getState().openFiles,
    failure,
    setFileContents: (update) => {
      contents = typeof update === 'function' ? update(contents) : update
    }
  })

  expect(contents.a).toEqual(expected)
  expect(useAppStore.getState().editorDrafts.a).toBe(draft)
})
