// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { editor } from 'monaco-editor'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'

const store = vi.hoisted(() => {
  let state: { keybindings: KeybindingOverrides } = { keybindings: {} }
  const listeners = new Set<(next: typeof state) => void>()
  return {
    getState: () => state,
    subscribe: (listener: (next: typeof state) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setKeybindings: (keybindings: KeybindingOverrides) => {
      state = { keybindings }
      for (const listener of listeners) {
        listener(state)
      }
    }
  }
})

vi.mock('@/store/index', () => ({ useAppStore: store }))
vi.mock('@/lib/editor/monaco/monaco-setup', () => ({
  monaco: { editor: { ContentWidgetPositionPreference: { ABOVE: 1, BELOW: 2 } } }
}))

import { setupContextualCopy } from './setup-contextual-copy'

type Listener = (event?: { source?: string }) => void

/** Enough of a Monaco editor for the hint: one content widget, a selection and its events. */
function fakeEditor() {
  let widget: editor.IContentWidget | null = null
  let selection = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }
  const selectionListeners: Listener[] = []
  const container = document.createElement('div')
  const disposable = { dispose: () => {} }
  const event = () => () => disposable
  const instance = {
    addContentWidget: (added: editor.IContentWidget) => {
      widget = added
    },
    removeContentWidget: () => {},
    layoutContentWidget: () => {},
    getModel: () => ({ getLineMaxColumn: () => 10 }),
    getSelection: () => ({
      ...selection,
      isEmpty: () =>
        selection.startLineNumber === selection.endLineNumber &&
        selection.startColumn === selection.endColumn,
      getStartPosition: () => ({
        lineNumber: selection.startLineNumber,
        column: selection.startColumn
      }),
      getEndPosition: () => ({ lineNumber: selection.endLineNumber, column: selection.endColumn })
    }),
    getScrolledVisiblePosition: () => ({ top: 40, left: 10, height: 18 }),
    getLayoutInfo: () => ({ height: 400 }),
    getContainerDomNode: () => container,
    hasTextFocus: () => true,
    onDidChangeCursorSelection: (listener: Listener) => {
      selectionListeners.push(listener)
      return disposable
    },
    onDidScrollChange: event(),
    onDidFocusEditorText: event(),
    onDidBlurEditorText: event(),
    onDidLayoutChange: event(),
    onDidChangeModel: event(),
    onDidChangeModelContent: event(),
    onDidChangeConfiguration: event(),
    onDidContentSizeChange: event(),
    onDidChangeHiddenAreas: event(),
    onDidChangeModelDecorations: event(),
    onDidChangeViewZones: event(),
    onDidDispose: event()
  }
  setupContextualCopy({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every member setupContextualCopy and its hint refresh call.
    editorInstance: instance as unknown as editor.IStandaloneCodeEditor,
    filePath: '/repo/a.ts',
    setCopyToast: () => {},
    propsRef: { current: { relativePath: 'a.ts', language: 'typescript' } },
    copyToastTimeoutRef: { current: null }
  })
  const hint = (): HTMLElement => widget!.getDomNode()
  return {
    hint,
    hintVisible: () => hint().style.display === 'block',
    selectLines: (startLine: number, endLine: number) => {
      selection = {
        startLineNumber: startLine,
        startColumn: 1,
        endLineNumber: endLine,
        endColumn: 5
      }
      for (const listener of selectionListeners) {
        listener({ source: 'mouse' })
      }
    }
  }
}

beforeEach(() => {
  store.setKeybindings({})
})

describe('the Copy context selection hint', () => {
  it('shows the bound shortcut for a multi-line selection', () => {
    const editorView = fakeEditor()

    editorView.selectLines(1, 3)

    expect(editorView.hintVisible()).toBe(true)
    expect(editorView.hint().textContent).toMatch(/^Copy context \S/)
    expect(editorView.hint().textContent).not.toContain('Unassigned')
  })

  it('stays hidden when Copy Context has no shortcut, since nothing else runs it', () => {
    store.setKeybindings({ 'editor.copyContext': [] })
    const editorView = fakeEditor()

    editorView.selectLines(1, 3)

    expect(editorView.hintVisible()).toBe(false)
  })

  it('comes back once the action is bound again', () => {
    store.setKeybindings({ 'editor.copyContext': [] })
    const editorView = fakeEditor()
    editorView.selectLines(1, 3)

    store.setKeybindings({})
    editorView.selectLines(1, 4)

    expect(editorView.hintVisible()).toBe(true)
  })
})
