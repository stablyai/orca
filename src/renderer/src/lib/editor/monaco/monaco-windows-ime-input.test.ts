// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  captureInsertionTarget,
  insertText
} from '@/components/dictation/dictation-insertion-target'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { findOwnedTextControlPasteTarget } from '@/lib/text-input/paste/text-control-paste-ownership'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { installMonacoWindowsImeInput } from './monaco-windows-ime-input'

beforeAll(() => installMonacoWindowsImeInput(monaco, true))
beforeEach(stubCanvasMeasureText)
afterEach(() => {
  monaco.editor.getEditors().forEach((editor) => editor.dispose())
  monaco.editor.getModels().forEach((model) => model.dispose())
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function createHost(): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  return host
}

function focusEditor(
  options: monaco.editor.IStandaloneEditorConstructionOptions
): monaco.editor.IStandaloneCodeEditor {
  const editor = monaco.editor.create(createHost(), {
    value: 'text',
    overviewRulerLanes: 0,
    ...options
  })
  editor.focus()
  return editor
}

it('does not report dictation as landed when a read-only editor drops it', async () => {
  const editor = focusEditor({ readOnly: true })
  const target = captureInsertionTarget()

  expect(target && (await insertText('hello', target))).toBe(false)
  expect(editor.getValue()).toBe('text')
})

it('leaves large pastes and app shortcuts to the editor instead of claiming its textarea', () => {
  focusEditor({})

  expect(document.activeElement?.matches('textarea.inputarea')).toBe(true)
  expect(findOwnedTextControlPasteTarget()).toBeNull()
  expect(isEditableTarget(document.activeElement)).toBe(false)
})

it('keeps text-field shortcuts and paste for an editor that already chose textarea input', () => {
  focusEditor({ editContext: false })

  expect(document.activeElement?.matches('textarea.inputarea')).toBe(true)
  expect(findOwnedTextControlPasteTarget()).toBe(document.activeElement)
  expect(isEditableTarget(document.activeElement)).toBe(true)
})

it('gives the modified side of a diff the same textarea handling as a file editor', () => {
  const diff = monaco.editor.createDiffEditor(createHost(), {
    overviewRulerLanes: 0,
    renderOverviewRuler: false
  })
  diff.setModel({
    original: monaco.editor.createModel('before'),
    modified: monaco.editor.createModel('after')
  })
  diff.getModifiedEditor().focus()

  expect(document.activeElement?.matches('textarea.inputarea')).toBe(true)
  expect(findOwnedTextControlPasteTarget()).toBeNull()
  expect(isEditableTarget(document.activeElement)).toBe(false)
  diff.dispose()
})
