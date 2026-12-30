import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { expect, it, vi } from 'vitest'
import { detachedEditorBufferId } from '@/store/slices/editor/buffers/editor-buffer-views'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import { disposeParkedEditorModelsBatch } from './parked-editor-model-disposal'

const worktreeId = personWorkspaceKey({
  folderWorkspaceId: 'home',
  botId: 'bot',
  accountId: 'user'
})
const state = {
  openFiles: ['alias', 'other', 'one', 'two'].map((id) =>
    makeOpenFile({ id, filePath: id === 'alias' ? '/two' : `/${id}`, worktreeId })
  ),
  editorBufferIdOf: {},
  editorBufferViews: {},
  editorDrafts: {},
  editorBufferKept: {}
}
const disposed: string[] = []
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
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
          dispose: () => disposed.push(`${uri.scheme}:${uri.path}`)
        })
      }
    })
  }
}))

// #69925 rebuilt every unrelated model URI for each hidden group that parked.
it('shares URI resolution across parks but rechecks live alias drafts', () => {
  let reads = 0
  Object.defineProperty(state.openFiles[1], 'filePath', {
    get() {
      reads++
      return '/other'
    }
  })
  state.editorDrafts = { alias: 'pending' }
  disposeParkedEditorModelsBatch(['two'])
  expect(reads).toBe(0)

  state.editorDrafts = {}
  disposeParkedEditorModelsBatch(['one'])
  disposeParkedEditorModelsBatch(['two'])
  state.editorDrafts = { alias: 'pending' }
  disposeParkedEditorModelsBatch(['two'])
  expect(disposed).toEqual(['vscode-remote:/one', 'vscode-remote:/two'])
  expect(reads).toBe(1)

  state.editorBufferIdOf = { alias: detachedEditorBufferId('alias') }
  disposeParkedEditorModelsBatch(['two'])
  expect(disposed).toEqual(['vscode-remote:/one', 'vscode-remote:/two', 'vscode-remote:/two'])
})
