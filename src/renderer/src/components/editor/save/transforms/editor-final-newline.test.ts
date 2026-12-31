// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { insertFinalNewlineBeforeSave } from './editor-final-newline'

const MODEL_URI = 'file:///repo/config.json'

vi.mock('@/lib/editor/monaco/editor-model-registry', () => ({
  editorModelRegistry: { get: () => monaco }
}))
vi.mock('@/lib/editor/monaco/editor-code-view-tab', () => ({
  editorTabModelUri: () => MODEL_URI
}))
vi.mock('@/store/slices/editor/buffers/editor-pending-flush', () => ({
  hasPendingEditorBufferChange: () => false
}))

afterEach(() => {
  monaco.editor.getModels().forEach((model) => model.dispose())
})

it('redoes a formatter save that switched a CRLF file to LF without duplicating text', () => {
  // Why: the ending switch shared an undo step with the edit, so Redo replayed LF offsets on CRLF text.
  const before = '{\r\n  "port": 3000\r\n}'
  const formatted = '{\n  "port": 3000\n}\n'
  const model = monaco.editor.createModel(before, 'json', monaco.Uri.parse(MODEL_URI))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transform reads only the file id
  const file = { id: 'f' } as OpenFile
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transform reads only these fields
  const state = {
    editorDrafts: {},
    openFiles: [{ id: 'f', isDirty: false }],
    setEditorDraft: () => {},
    markFileDirty: () => {}
  } as unknown as AppState

  insertFinalNewlineBeforeSave(state, file, formatted, before)
  expect(model.getValue()).toBe(formatted)
  model.undo()
  model.undo()
  expect(model.getValue()).toBe(before)
  model.redo()
  model.redo()

  expect(model.getValue()).toBe(formatted)
})
