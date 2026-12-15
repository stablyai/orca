// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import {
  editorSelectionCache,
  editorViewStateCache,
  markdownModePositionCache,
  scrollTopCache
} from '../../model-lifetime/retention/editor-view-state-cache'
import {
  restoreMonacoViewState,
  snapshotMonacoViewState
} from '../../monaco/monaco-view-state-persistence'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { autoFocusRichEditor } from '../instance/rich-markdown-auto-focus'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import {
  richMarkdownPosToSourceLine,
  sourceLineToRichMarkdownPos
} from './rich-markdown-mode-position'
import { useEditorScrollRestore } from './useEditorScrollRestore'

const key = 'novel.md'
const compact = '# One\n# Two\n# Three'
const chapters = Array.from({ length: 24 }, (_, i) => `# Chapter ${i + 1}`).join('\n\n')
const dispose: (() => void)[] = []
monaco.languages.register({ id: 'markdown' })

beforeEach(() => {
  vi.useFakeTimers()
  stubCanvasMeasureText()
})

afterEach(() => {
  cleanup()
  while (dispose.length) {
    dispose.pop()?.()
  }
  vi.restoreAllMocks()
  vi.useRealTimers()
  editorSelectionCache.clear()
  editorViewStateCache.clear()
  markdownModePositionCache.clear()
  scrollTopCache.clear()
})

async function frames(milliseconds = 64): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds)
  })
}

function sourceModel(language = 'markdown', content = chapters) {
  const model = monaco.editor.createModel(content, language)
  dispose.push(() => model.dispose())
  return model
}

function openRaw(model = sourceModel()) {
  const raw = monaco.editor.create(document.createElement('div'), {
    model,
    dimension: { width: 600, height: 100 },
    lineHeight: 24,
    minimap: { enabled: false }
  })
  dispose.push(() => raw.dispose())
  restoreMonacoViewState(raw, key, () => false)
  return raw
}

function openRich(content = chapters, hasPendingAnchor = false) {
  const container = document.createElement('div')
  document.body.append(container)
  const cancelAutoFocusRef: { current: (() => void) | null } = { current: null }
  const editor = new Editor({
    element: container,
    extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
    content,
    contentType: 'markdown',
    onCreate: ({ editor: created }) => {
      cancelAutoFocusRef.current?.()
      cancelAutoFocusRef.current = autoFocusRichEditor(created, container)
    }
  })
  dispose.push(() => {
    cancelAutoFocusRef.current?.()
    editor.destroy()
    container.remove()
  })

  // Supply only the geometry missing from happy-dom. Each heading occupies 40 pixels.
  const starts: number[] = []
  editor.state.doc.forEach((_, offset) => starts.push(offset + 1))
  Object.defineProperties(container, {
    clientHeight: { value: 100, configurable: true },
    scrollHeight: { value: starts.length * 40, configurable: true }
  })
  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 25, 600, 100))
  vi.spyOn(editor.view, 'posAtCoords').mockImplementation(({ top }) => {
    const pos = starts[Math.floor((top - 25 + container.scrollTop) / 40)]
    return pos === undefined ? null : { pos, inside: pos - 1 }
  })
  vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos) => {
    const top = 25 + editor.state.doc.resolve(pos).index(0) * 40 - container.scrollTop
    return { left: 0, right: 0, top, bottom: top + 20 }
  })
  const rootRef = { current: container }
  const { unmount, rerender } = renderHook<void, Editor | null>(
    (current) =>
      useEditorScrollRestore(rootRef, `${key}:rich`, current, {
        rootRef,
        cancelAutoFocusRef,
        markdownSourceLineOffset: 0,
        hasPendingAnchor
      }),
    { initialProps: null }
  )
  rerender(editor)
  return { editor, container, unmount }
}

function openShortRich() {
  markdownModePositionCache.set(key, { mode: 'source', topLine: 1, cursorLine: 3 })
  const { editor, container } = openRich('# One\n\n# Two\n\n# Three')
  Object.defineProperties(container, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 90 }
  })
  return editor
}

it.each([
  ['LF', compact],
  ['CRLF', '# One\r\n# Two\r\n# Three']
])('maps consecutive headings to their original %s lines in both directions', (_, source) => {
  const { editor } = openRich(source)
  expect(richMarkdownPosToSourceLine(editor, 6)).toBe(2)
  expect(richMarkdownPosToSourceLine(editor, 11)).toBe(3)
  expect(sourceLineToRichMarkdownPos(editor, 2)).toBe(6)
  expect(sourceLineToRichMarkdownPos(editor, 3)).toBe(11)
})

it('keeps line two through a Rich to Raw to Rich switch between consecutive headings', async () => {
  const first = openRich(compact)
  first.editor.commands.setTextSelection(6)
  first.unmount()
  const raw = openRaw(sourceModel('markdown', compact))
  await frames()
  expect(raw.getPosition()?.lineNumber).toBe(2)
  snapshotMonacoViewState({ current: raw }, key)
  const second = openRich(compact)
  // The document-link refresh on mount lets Tiptap append its synthetic trailing paragraph.
  second.editor.view.dispatch(second.editor.state.tr.setMeta('docLinksUpdated', true))
  await frames()
  expect(second.editor.state.selection.$head.parent.textContent).toBe('Two')
  second.unmount()
  expect(markdownModePositionCache.get(key)?.cursorLine).toBe(2)
})

it('counts extra blank lines and interpolates within a fence adjoining headings', () => {
  const spaced = openRich('# One\n\n\n\n# Two').editor
  expect(richMarkdownPosToSourceLine(spaced, 8)).toBe(5)
  expect(sourceLineToRichMarkdownPos(spaced, 5)).toBe(8)
  const fenced = openRich('# One\n```js\na\nb\n```\n# Two').editor
  expect(richMarkdownPosToSourceLine(fenced, 7)).toBe(3)
  expect(sourceLineToRichMarkdownPos(fenced, 4)).toBe(9)
  expect(richMarkdownPosToSourceLine(fenced, 11)).toBe(6)
  expect(sourceLineToRichMarkdownPos(fenced, 6)).toBe(11)
})

it('restores a stable short document by the second frame', async () => {
  const editor = openShortRich()
  await frames(32)
  expect(editor.state.selection.$head.parent.textContent).toBe('Two')
  expect(markdownModePositionCache.get(key)?.mode).toBe('rich')
})

it.each([0, 16])(
  'retires a pending handoff when the user selects another heading after %i ms',
  async (delay) => {
    const editor = openShortRich()
    if (delay) {
      await frames(delay)
    }
    editor.commands.setTextSelection(11)
    expect(markdownModePositionCache.get(key)?.mode).toBe('rich')
    await frames(512)
    expect(editor.state.selection.$head.parent.textContent).toBe('Three')
  }
)

it('opens Raw at chapter 20 after leaving a saved Raw view at chapter 3', async () => {
  const model = sourceModel()
  const first = openRich()
  first.container.scrollTop = 80
  first.unmount()
  expect(markdownModePositionCache.get(key)).toEqual({ mode: 'rich', topLine: 5, cursorLine: 5 })
  const raw = openRaw(model)
  await frames()
  expect(raw.getScrollTop()).toBe(96)
  expect(raw.getPosition()?.lineNumber).toBe(5)
  raw.setScrollTop(96)
  raw.setPosition({ lineNumber: 5, column: 3 })
  snapshotMonacoViewState({ current: raw }, key)

  const second = openRich()
  await frames()
  expect(second.container.scrollTop).toBe(80)
  second.container.scrollTop = 760
  second.unmount()
  const reopened = openRaw(model)
  await frames()
  expect(reopened.getScrollTop()).toBe(912)
  expect(reopened.getPosition()?.lineNumber).toBe(39)
})

it('keeps a visible caret through Rich autofocus and replaces an offscreen one with the passage', async () => {
  const raw = openRaw()
  raw.setPosition({ lineNumber: 7, column: 4 })
  raw.setScrollTop(96)
  snapshotMonacoViewState({ current: raw }, key)
  const rich = openRich()
  await frames()
  expect(rich.container.scrollTop).toBe(80)
  expect(rich.editor.state.selection.$head.parent.textContent).toBe('Chapter 4')
  rich.unmount()

  const next = openRaw()
  await frames()
  expect(next.getPosition()?.lineNumber).toBe(7)
  next.setScrollTop(912)
  snapshotMonacoViewState({ current: next }, key)
  const last = openRich()
  await frames()
  expect(last.container.scrollTop).toBe(760)
  expect(last.editor.state.selection.$head.parent.textContent).toBe('Chapter 20')
})

it('restores exact same-mode state between switches, including the Raw column and partial line', async () => {
  const model = sourceModel()
  const raw = openRaw(model)
  raw.setPosition({ lineNumber: 7, column: 4 })
  raw.setScrollTop(109)
  snapshotMonacoViewState({ current: raw }, key)
  const sameRaw = openRaw(model)
  await frames()
  expect(sameRaw.getScrollTop()).toBe(109)
  expect(sameRaw.getPosition()).toMatchObject({ lineNumber: 7, column: 4 })
  snapshotMonacoViewState({ current: sameRaw }, key)

  const rich = openRich()
  await frames()
  // Monaco reports the first fully visible line, here the blank line before chapter 4.
  expect(rich.container.scrollTop).toBe(120)
  rich.container.scrollTop = 127
  rich.unmount()
  const sameRich = openRich()
  await frames()
  expect(sameRich.container.scrollTop).toBe(127)
})

it('keeps the last passage if either editor unmounts before its first frame', async () => {
  const model = sourceModel()
  const first = openRich()
  first.container.scrollTop = 760
  first.unmount()
  const interrupted = openRaw(model)
  snapshotMonacoViewState({ current: interrupted }, key)
  interrupted.dispose()
  const raw = openRaw(model)
  await frames()
  expect(raw.getPosition()?.lineNumber).toBe(39)
  snapshotMonacoViewState({ current: raw }, key)
  openRich().unmount()
  const rich = openRich()
  await frames()
  expect(rich.container.scrollTop).toBe(760)
  expect(rich.editor.state.selection.$head.parent.textContent).toBe('Chapter 20')
})

it('maps front matter to the first body block and offsets later headings in both directions', () => {
  const { editor } = openRich('# One\n\n# Two')
  expect(richMarkdownPosToSourceLine(editor, 6, 4)).toBe(7)
  expect(sourceLineToRichMarkdownPos(editor, 7, 4)).toBe(6)
  expect(sourceLineToRichMarkdownPos(editor, 2, 4)).toBe(1)
  expect(sourceLineToRichMarkdownPos(editor, 4, 4)).toBe(1)
})

it('maps the middle of a fence and a list within their block bounds', () => {
  const fence = openRich('```\nalpha\nbeta\ngamma\n```').editor
  expect(sourceLineToRichMarkdownPos(fence, 3)).toBe(10)
  expect(richMarkdownPosToSourceLine(fence, 10)).toBe(3)
  const list = openRich('- one\n- two\n- six').editor
  expect(sourceLineToRichMarkdownPos(list, 2)).toBe(12)
  expect(richMarkdownPosToSourceLine(list, 12)).toBe(2)
})

it('leaves a pending heading jump in control and retires the Raw position', async () => {
  scrollTopCache.set(`${key}:rich`, 80)
  const raw = openRaw()
  raw.setScrollTop(912)
  snapshotMonacoViewState({ current: raw }, key)
  const rich = openRich(chapters, true)
  await frames()
  expect(rich.container.scrollTop).toBe(0)
  expect(rich.editor.state.selection.$head.parent.textContent).toBe('Chapter 1')
  expect(markdownModePositionCache.get(key)?.mode).toBe('rich')
})

it('waits for a hidden Rich pane to lay out before restoring and falls back across gaps', async () => {
  const raw = openRaw()
  raw.setScrollTop(912)
  snapshotMonacoViewState({ current: raw }, key)
  const rich = openRich()
  Object.defineProperty(rich.container, 'clientHeight', { value: 0 })
  await frames()
  expect(markdownModePositionCache.get(key)?.mode).toBe('source')
  Object.defineProperty(rich.container, 'clientHeight', { value: 100 })
  await frames()
  expect(rich.container.scrollTop).toBe(760)

  vi.spyOn(rich.editor.view, 'posAtCoords').mockReturnValue(null)
  rich.container.scrollTop = 70
  rich.unmount()
  expect(markdownModePositionCache.get(key)).toEqual({ mode: 'rich', topLine: 5, cursorLine: 5 })
})

it('ignores a collapsed Rich viewport and an empty Raw visible range', async () => {
  const first = openRich()
  first.container.scrollTop = 760
  first.unmount()
  const hidden = openRich()
  Object.defineProperty(hidden.container, 'clientHeight', { value: 0 })
  hidden.container.scrollTop = 0
  hidden.unmount()
  const raw = openRaw()
  await frames()
  expect(raw.getPosition()?.lineNumber).toBe(39)
  vi.spyOn(raw, 'getVisibleRanges').mockReturnValue([])
  raw.setScrollTop(0)
  snapshotMonacoViewState({ current: raw }, key)
  expect(markdownModePositionCache.get(key)).toEqual({
    mode: 'source',
    topLine: 39,
    cursorLine: 39
  })
})

it('does not share a non-Markdown model position', () => {
  const raw = openRaw(sourceModel('plaintext'))
  raw.setScrollTop(912)
  snapshotMonacoViewState({ current: raw }, key)
  expect(markdownModePositionCache.has(key)).toBe(false)
})
