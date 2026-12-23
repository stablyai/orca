// @vitest-environment happy-dom
import { beforeAll, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { FileContent } from '../loading/editor-panel-content-types'
import { applyEditorFileLoadFailure } from './editor-deleted-file-reload'

const message = "ENOENT: no such file or directory, open '/repo/a.ts'"
const failure: FileContent = { content: '', isBinary: false, loadError: message }

const loadedBefore: [string, Record<string, FileContent>, string][] = [
  ['the saved text', { a: { content: 'saved', isBinary: false, isStale: true } }, 'saved'],
  ['nothing, as after a relaunch', {}, ''],
  ['a failed read', { a: failure }, '']
]

beforeAll(() => {
  useAppStore.setState({
    openFiles: [
      {
        id: 'a',
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        isDirty: true,
        mode: 'edit'
      }
    ],
    editorDrafts: { a: 'saved and typed' }
  })
})

it.each(loadedBefore)(
  'shows the unsaved text of a deleted file over %s',
  (_name, before, savedText) => {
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
    // A load error would replace the draft on screen; the saved text must never equal the draft.
    expect(contents.a).toEqual({ content: savedText, isBinary: false, isStale: true })
  }
)
