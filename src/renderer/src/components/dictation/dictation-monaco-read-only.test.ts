// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { captureInsertionTarget } from './dictation-insertion-target'
import { createDictationTranscriptDelivery } from './dictation-transcript-delivery'
import { handleAppMenuPasteRequest } from '@/lib/clipboard/menu/app-menu-paste'
import { installMonacoWindowsImeInput } from '@/lib/editor/monaco/monaco-windows-ime-input'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'

const disposables: { dispose: () => void }[] = []
const writeClipboardText = vi.fn(async (_text: string) => {})
// happy-dom canvases cannot draw the overview ruler.
const HEADLESS_OPTIONS = { overviewRulerLanes: 0, renderOverviewRuler: false }

beforeAll(() => {
  // Windows default: Monaco takes input through its hidden textarea.
  installMonacoWindowsImeInput(monaco, true)
})

beforeEach(() => {
  stubCanvasMeasureText()
  writeClipboardText.mockClear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardText } }
  })
})

afterEach(() => {
  // Editors before the models they show.
  disposables
    .splice(0)
    .toReversed()
    .forEach((disposable) => disposable.dispose())
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function track<T extends { dispose: () => void }>(disposable: T): T {
  disposables.push(disposable)
  return disposable
}

function attachedHost(): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  return host
}

function textModel(value: string): monaco.editor.ITextModel {
  return track(monaco.editor.createModel(value, 'plaintext'))
}

/** Dictates `text` into whatever is focused, the way a session's final transcript lands. */
async function dictate(text: string): Promise<boolean> {
  const delivery = createDictationTranscriptDelivery()
  delivery(text, captureInsertionTarget())
  return delivery.settled()
}

it('copies dictation instead of reporting it landed in a read-only file editor', async () => {
  const model = textModel('const a = 1')
  const editor = track(
    monaco.editor.create(attachedHost(), { ...HEADLESS_OPTIONS, model, readOnly: true })
  )
  editor.focus()

  expect(await dictate('hello')).toBe(false)
  expect(model.getValue()).toBe('const a = 1')
  expect(writeClipboardText).toHaveBeenCalledWith('hello')
})

it('copies dictation aimed at the read-only original side of a diff', async () => {
  const original = textModel('before')
  const modified = textModel('after')
  const diffEditor = track(monaco.editor.createDiffEditor(attachedHost(), HEADLESS_OPTIONS))
  diffEditor.setModel({ original, modified })
  diffEditor.getOriginalEditor().focus()

  expect(await dictate('hello')).toBe(false)
  expect(original.getValue()).toBe('before')
  expect(writeClipboardText).toHaveBeenCalledWith('hello')
})

it('inserts dictation into the editable side of a diff', async () => {
  const original = textModel('before')
  const modified = textModel('after')
  const diffEditor = track(monaco.editor.createDiffEditor(attachedHost(), HEADLESS_OPTIONS))
  diffEditor.setModel({ original, modified })
  const modifiedEditor = diffEditor.getModifiedEditor()
  modifiedEditor.setPosition({ lineNumber: 1, column: 6 })
  modifiedEditor.focus()

  expect(await dictate('hello')).toBe(true)
  expect(modified.getValue()).toBe('after hello')
  expect(writeClipboardText).not.toHaveBeenCalled()
})

it('leaves a combined diff section that picks its own input path as it was', async () => {
  const original = textModel('before')
  const modified = textModel('after')
  // Combined diff sections pass editContext: false themselves, so the Windows default skips them.
  const diffEditor = track(
    monaco.editor.createDiffEditor(attachedHost(), {
      ...HEADLESS_OPTIONS,
      editContext: false,
      readOnly: true
    })
  )
  diffEditor.setModel({ original, modified })
  const modifiedEditor = diffEditor.getModifiedEditor()
  modifiedEditor.focus()

  await dictate('hello')

  expect(modifiedEditor.getOption(monaco.editor.EditorOption.domReadOnly)).toBe(false)
  expect(modified.getValue()).toBe('after')
})

it('does not claim an app-menu paste into a read-only file editor', async () => {
  const model = textModel('const a = 1')
  const editor = track(
    monaco.editor.create(attachedHost(), { ...HEADLESS_OPTIONS, model, readOnly: true })
  )
  editor.focus()
  const performNativePaste = vi.fn()

  const result = await handleAppMenuPasteRequest({
    readClipboardText: async () => 'pasted',
    performNativePaste,
    dispatchOwnedPasteEvent: () => false
  })

  expect(result).toEqual({ status: 'native-fallback', reason: 'no-owned-target' })
  expect(model.getValue()).toBe('const a = 1')
})
