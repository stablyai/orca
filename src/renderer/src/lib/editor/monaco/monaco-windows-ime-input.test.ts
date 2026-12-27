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

function focusEditor(readOnly: boolean): monaco.editor.IStandaloneCodeEditor {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = monaco.editor.create(host, { value: 'text', overviewRulerLanes: 0, readOnly })
  editor.focus()
  return editor
}

it('does not report dictation as landed when a read-only editor drops it', async () => {
  const editor = focusEditor(true)
  const target = captureInsertionTarget()

  expect(target && (await insertText('hello', target))).toBe(false)
  expect(editor.getValue()).toBe('text')
})

it('leaves large pastes and app shortcuts to the editor instead of claiming its textarea', () => {
  focusEditor(false)

  expect(document.activeElement?.matches('textarea.inputarea')).toBe(true)
  expect(findOwnedTextControlPasteTarget()).toBeNull()
  expect(isEditableTarget(document.activeElement)).toBe(false)
})
