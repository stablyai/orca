import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { expect, it, vi } from 'vitest'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { disposeParkedEditorModels } from './parked-editor-model-disposal'

const state = {
  openFiles: ['other', 'one', 'two', 'alias'].map((id) =>
    makeOpenFile({ id, filePath: id === 'alias' ? '/two' : `/${id}`, worktreeId: 'wt' })
  ),
  editorBufferIdOf: {},
  editorBufferViews: {},
  editorDrafts: {},
  editorBufferKept: {}
}
const disposed: string[] = []
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('../identity/editor-model-owner', () => ({ getEditorModelOwnerKey: () => '' }))
vi.mock('@/lib/editor/monaco/editor-model-registry', () => ({
  editorModelRegistry: {
    get: () => ({
      Uri: URI,
      editor: {
        getModel: (uri: URI) => ({
          isDisposed: () => false,
          isAttachedToEditor: () => false,
          canUndo: () => false,
          canRedo: () => false,
          dispose: () => disposed.push(uri.path)
        })
      }
    })
  }
}))

// #69925 rebuilt every unrelated model URI for each hidden group that parked.
it('shares URI resolution across parks but rechecks live alias drafts', () => {
  let reads = 0
  Object.defineProperty(state.openFiles[0], 'filePath', {
    get() {
      reads++
      return '/other'
    }
  })
  disposeParkedEditorModels('one')
  state.editorDrafts = { alias: 'pending' }
  disposeParkedEditorModels('two')
  expect(disposed).toEqual(['/one'])
  expect(reads).toBe(1)
})
