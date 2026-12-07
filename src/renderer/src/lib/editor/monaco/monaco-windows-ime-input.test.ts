// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { installMonacoWindowsImeInput } from './monaco-windows-ime-input'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'

const { EditorOption } = monaco.editor
const disposables: { dispose: () => void }[] = []

beforeAll(() => {
  stubCanvasMeasureText()
  installMonacoWindowsImeInput(monaco, true)
})

afterEach(() => {
  disposables.splice(0).forEach((disposable) => disposable.dispose())
})

function track<T extends { dispose: () => void }>(disposable: T): T {
  disposables.push(disposable)
  return disposable
}

it('creates Windows code editors on the textarea input path', () => {
  const editorInstance = track(monaco.editor.create(document.createElement('div')))

  expect(editorInstance.getOption(EditorOption.editContext)).toBe(false)
})

it('creates both sides of a Windows diff editor on the textarea input path', () => {
  const diffEditor = track(monaco.editor.createDiffEditor(document.createElement('div')))

  expect(diffEditor.getOriginalEditor().getOption(EditorOption.editContext)).toBe(false)
  expect(diffEditor.getModifiedEditor().getOption(EditorOption.editContext)).toBe(false)
})

it('makes a read-only textarea refuse DOM text entry unless the surface says otherwise', () => {
  const defaulted = track(monaco.editor.create(document.createElement('div'), { readOnly: true }))
  const explicit = track(
    monaco.editor.create(document.createElement('div'), { readOnly: true, domReadOnly: false })
  )

  expect(defaulted.getOption(EditorOption.domReadOnly)).toBe(true)
  expect(explicit.getOption(EditorOption.domReadOnly)).toBe(false)
})

it('keeps a surface that explicitly opts into EditContext', () => {
  const editorInstance = track(
    monaco.editor.create(document.createElement('div'), { editContext: true })
  )

  expect(editorInstance.getOption(EditorOption.editContext)).toBe(true)
})

it('leaves the Monaco factories untouched off Windows', () => {
  const create: typeof monaco.editor.create = () => {
    throw new Error('not called')
  }
  const createDiffEditor: typeof monaco.editor.createDiffEditor = () => {
    throw new Error('not called')
  }
  const namespace = { editor: { create, createDiffEditor } }

  installMonacoWindowsImeInput(namespace, false)

  expect(namespace.editor.create).toBe(create)
  expect(namespace.editor.createDiffEditor).toBe(createDiffEditor)
})
