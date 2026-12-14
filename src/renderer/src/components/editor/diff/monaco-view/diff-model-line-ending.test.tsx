// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  onDiffModelEdit,
  useDiffModelDiskLineEnding,
  useDiffModelLineEnding
} from './diff-model-line-ending'

const CRLF = monaco.editor.EndOfLineSequence.CRLF
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve))

beforeEach(() => {
  stubCanvasMeasureText()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  monaco.editor.getEditors().forEach((editorInstance) => editorInstance.dispose())
  monaco.editor.getModels().forEach((model) => model.dispose())
})

/** A one-line model on a Windows client, where Monaco defaults to CRLF. */
function windowsModel(text: string): monaco.editor.ITextModel {
  const model = monaco.editor.createModel(text, 'plaintext')
  model.setEOL(CRLF)
  return model
}

it("gives every model a diff swaps in the host's ending without reporting the switch as an edit", async () => {
  const modifiedEditor = monaco.editor.create(document.createElement('div'), {
    model: windowsModel('1.2.3')
  })
  const edits: string[] = []
  onDiffModelEdit(modifiedEditor, () => edits.push(modifiedEditor.getValue()))
  renderHook(() => useDiffModelLineEnding(modifiedEditor, '\n', 'plaintext'))

  // A save or disk reload rotates the modified model under the same editor.
  modifiedEditor.setModel(windowsModel('1.2.4'))
  await settle()
  const model = modifiedEditor.getModel()!
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text: '1.2.4\nnext' }],
    () => null
  )

  expect(edits).toEqual(['1.2.4\nnext'])
})

it('keeps an LF file LF when its disk text reaches a one-line model held on CRLF', async () => {
  const file: OpenFile = {
    id: 'tab',
    filePath: '/repo/VERSION',
    relativePath: 'VERSION',
    worktreeId: 'wt-1',
    language: 'plaintext',
    isDirty: false,
    mode: 'edit'
  }
  useAppStore.setState({ openFiles: [file], editorDrafts: {} })
  const modifiedEditor = monaco.editor.create(document.createElement('div'), {
    model: monaco.editor.createModel('1.2.3', 'plaintext')
  })
  const edits: string[] = []
  onDiffModelEdit(modifiedEditor, () => edits.push(modifiedEditor.getValue()))
  const { rerender } = renderHook(
    ({ content }) => {
      useDiffModelLineEnding(modifiedEditor, '\r\n', 'plaintext')
      useDiffModelDiskLineEnding(modifiedEditor, file.id, content)
    },
    { initialProps: { content: '1.2.3' } }
  )
  const model = modifiedEditor.getModel()!
  expect(model.getEOL()).toBe('\r\n')

  rerender({ content: 'a\nb' })
  // @monaco-editor/react applies the prop in a passive effect, after queued microtasks.
  await settle()
  modifiedEditor.executeEdits('', [{ range: model.getFullModelRange(), text: 'a\nb' }])

  expect(model.getValue()).toBe('a\nb')
  expect(edits).toEqual(['a\nb'])
})
