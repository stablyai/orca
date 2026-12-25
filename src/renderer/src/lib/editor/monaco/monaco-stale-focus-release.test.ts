// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { installMonacoStaleFocusRelease } from './monaco-stale-focus-release'

const cleanups: (() => void)[] = []

beforeEach(() => {
  stubCanvasMeasureText()
})

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.restoreAllMocks()
})

function mountEditor(value: string): {
  editor: monaco.editor.IStandaloneCodeEditor
  input: HTMLTextAreaElement
} {
  const container = document.body.appendChild(document.createElement('div'))
  const editor = monaco.editor.create(container, { value, language: 'plaintext' })
  cleanups.push(() => {
    editor.getModel()?.dispose()
    editor.dispose()
    container.remove()
  })
  const input = container.querySelector<HTMLTextAreaElement>('textarea.inputarea')
  if (!input) {
    throw new Error('expected an input element')
  }
  return { editor, input }
}

it('types into the focused editor after a switch the page saw no blur for', () => {
  cleanups.push(installMonacoStaleFocusRelease(monaco))
  const hidden = mountEditor('hidden')
  const visible = mountEditor('visible')
  // A page without window focus moves activeElement but sends neither event.
  const swallow = (event: Event): void => event.stopImmediatePropagation()
  hidden.input.addEventListener('blur', swallow, { capture: true, once: true })
  document.body.addEventListener('focus', swallow, true)
  hidden.editor.focus()
  visible.editor.focus()
  document.body.removeEventListener('focus', swallow, true)

  // The window gets focus: the browser announces it, then the active element's focus.
  window.dispatchEvent(new FocusEvent('focus'))
  visible.input.dispatchEvent(new FocusEvent('focus'))
  visible.input.value = 'NEW '
  visible.input.setSelectionRange(4, 4)
  visible.input.dispatchEvent(new InputEvent('input', { data: 'NEW ', inputType: 'insertText' }))

  expect(hidden.editor.getValue()).toBe('hidden')
  expect(visible.editor.getValue()).toBe('NEW visible')
})
