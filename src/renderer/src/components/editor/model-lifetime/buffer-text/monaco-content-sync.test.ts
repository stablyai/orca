// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncContentOnMount, syncContentUpdate } from './monaco-content-sync'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'

const models: monaco.editor.ITextModel[] = []
const editors: monaco.editor.IStandaloneCodeEditor[] = []

beforeEach(() => {
  stubCanvasMeasureText()
})

afterEach(() => {
  vi.restoreAllMocks()
  editors.splice(0).forEach((editorInstance) => editorInstance.dispose())
  models.splice(0).forEach((model) => model.dispose())
})

function createEditor(content: string): {
  model: monaco.editor.ITextModel
  editorInstance: monaco.editor.IStandaloneCodeEditor
} {
  const model = monaco.editor.createModel(content, 'plaintext')
  models.push(model)
  const editorInstance = monaco.editor.create(document.createElement('div'), { model })
  editors.push(editorInstance)
  return { model, editorInstance }
}

it('replaces only changed lines, keeping marks on unchanged lines below and one undo step', () => {
  const { model, editorInstance } = createEditor('one\r\ntwo\r\nthree\r\nkeep\r\nend')
  const [noteId] = model.deltaDecorations(
    [],
    [
      {
        range: new monaco.Range(4, 1, 4, 5),
        options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
      }
    ]
  )

  syncContentUpdate(editorInstance, 'one\nnew\nTWO\nTHREE\nadded\nkeep\nend')

  expect(model.getValue()).toBe('one\r\nnew\r\nTWO\r\nTHREE\r\nadded\r\nkeep\r\nend')
  expect(model.getDecorationRange(noteId)?.toString()).toBe('[6,1 -> 6,5]')
  model.undo()
  expect(model.getValue()).toBe('one\r\ntwo\r\nthree\r\nkeep\r\nend')
})

it('keeps typed text on its line when lines are added to the file above and below it', () => {
  const { model, editorInstance } = createEditor('one\ntwo\nthree')
  editorInstance.setPosition({ lineNumber: 3, column: 'three'.length + 1 })

  syncContentUpdate(editorInstance, 'new\none\ntwo\nthree')
  editorInstance.trigger('keyboard', 'type', { text: ' is' })
  syncContentUpdate(editorInstance, 'new\none\ntwo\nthree is\nend')
  editorInstance.trigger('keyboard', 'type', { text: ' mine' })

  expect(model.getValue()).toBe('new\none\ntwo\nthree is mine\nend')
})

it.each([
  { typed: 'let n=1', formatted: 'let n = 1;', at: [1, 8, 1, 8], result: 'let n = 1X;\nend' },
  { typed: 'let n =1 ', formatted: 'let n = 1;', at: [1, 10, 1, 10], result: 'let n = 1X;\nend' },
  { typed: 'foo( a,b )', formatted: 'foo(a, b);', at: [1, 1, 1, 9], result: 'X);\nend' },
  {
    typed: 'add(first, second)',
    formatted: 'add(\n  first,\n  second,\n)',
    at: [1, 19, 1, 19],
    result: 'add(\n  first,\n  second,\n)X\nend'
  },
  {
    typed: 'add(first, second)',
    formatted: 'add(\n  first,\n  second,\n)',
    at: [1, 19, 2, 1],
    result: 'add(\n  first,\n  second,\n)Xend'
  },
  {
    typed: 'add(first, second)',
    formatted: 'add(\n  first,\n  second,\n)',
    at: [2, 1, 1, 19],
    result: 'add(\n  first,\n  second,\n)Xend'
  },
  { typed: "s='hi'", formatted: 's = "hi";', at: [1, 7, 1, 7], result: 's = "hi"X;\nend' },
  { typed: "s='hi'", formatted: 's = "hi";', at: [1, 3, 1, 7], result: 's = X;\nend' },
  { typed: "s='hi'", formatted: 's = "hi";', at: [1, 7, 1, 3], result: 's = X;\nend' },
  {
    typed: 'a || b && c',
    formatted: 'a || (b && c)',
    at: [1, 1, 1, 6],
    result: 'X(b && c)\nend'
  },
  {
    typed: 'a || b && c',
    formatted: 'a || (b && c)',
    at: [1, 6, 1, 1],
    result: 'X(b && c)\nend'
  },
  {
    typed: 'const n = 1',
    formatted: 'const n = 1;',
    at: [1, 8, 1, 12],
    result: 'const nX;\nend'
  },
  { typed: '  if(a) {', formatted: '  if (a) {', at: [1, 1, 2, 4], result: 'X' },
  { typed: ' foo', formatted: '    foo', at: [1, 2, 1, 2], result: '    Xfoo\nend' },
  { typed: 'x = 1', formatted: 'x = 2\ny = 5', at: [1, 1, 1, 6], result: 'X\ny = 5\nend' },
  { typed: 'x = 1', formatted: 'x = 2\ny = 5', at: [1, 1, 2, 1], result: 'Xy = 5\nend' },
  { typed: 'a += 1', formatted: 'a += 2\nb += 1', at: [1, 1, 2, 1], result: 'Xb += 1\nend' },
  { typed: '# Title ', formatted: '# Title\n', at: [1, 9, 1, 9], result: '# TitleX\n\nend' }
])(
  'types at the same word when a save formats $typed with selection $at',
  ({ typed, formatted, at: [startLine, startColumn, line, column], result }) => {
    const { model, editorInstance } = createEditor(`${typed}\nend`)
    editorInstance.setSelection(new monaco.Selection(startLine, startColumn, line, column))

    syncContentUpdate(editorInstance, `${formatted}\nend`)
    editorInstance.trigger('keyboard', 'type', { text: 'X' })

    expect(model.getValue()).toBe(result)
  }
)

it('does not type over a line added right below a selected line', () => {
  const { model, editorInstance } = createEditor('a\nb\nSEL\nd')
  editorInstance.setSelection(new monaco.Range(3, 1, 4, 1))

  syncContentUpdate(editorInstance, 'a\nb\nSEL\nAGENT\nd')
  editorInstance.trigger('keyboard', 'type', { text: 'Z' })

  expect(model.getValue()).toBe('a\nb\nZAGENT\nd')
})

it.each(['update', 'mount'])(
  'keeps appended text when deleting a selected final line after %s',
  (path) => {
    // Why: Monaco grows a selection that ends where text arrives, so Backspace deleted the appended line.
    const before = 'requests\npytest\n'
    const after = `${before}ruff\n`
    const { model, editorInstance } = createEditor(before)
    const split = monaco.editor.create(document.createElement('div'), { model })
    editors.push(split)
    editorInstance.setSelection(new monaco.Selection(2, 1, 3, 1))
    split.setSelection(new monaco.Selection(3, 1, 2, 1))

    const unregister = editorModelRegistry.register(monaco)
    try {
      if (path === 'update') {
        syncContentUpdate(editorInstance, after, 'undoable', { diskText: true })
      } else {
        syncContentOnMount(editorInstance, after, 'undoable', undefined, { diskText: true })
      }
    } finally {
      unregister()
    }

    expect(editorInstance.getSelection()?.toString()).toBe('[2,1 -> 3,1]')
    split.trigger('keyboard', 'deleteLeft', {})

    expect(model.getValue()).toBe('requests\nruff\n')
  }
)

// Data loss: the pane that read the file first moved the other pane's caret, so typing went into other code.
it.each([
  { change: 'appended lines', line: 2, after: 'one\ntwo\nend', result: 'one\ntwo!\nend' },
  { change: 'a re-indented file', line: 1, after: '  one\n  two', result: '  one!\n  two' }
])('types at the same word when another pane first takes $change', ({ line, after, result }) => {
  const { model, editorInstance: otherPane } = createEditor('one\ntwo')
  const typingPane = monaco.editor.create(document.createElement('div'), { model })
  editors.push(typingPane)
  typingPane.setPosition({ lineNumber: line, column: 'one'.length + 1 })

  const unregister = editorModelRegistry.register(monaco)
  try {
    syncContentUpdate(otherPane, after)
  } finally {
    unregister()
  }
  typingPane.trigger('keyboard', 'type', { text: '!' })

  expect(model.getValue()).toBe(result)
})

it.each([
  { name: 'LF over CRLF', model: 'one\r\ntwo\r\n', disk: 'one\nTWO\n', eol: '\n' },
  { name: 'CRLF over LF', model: 'one\ntwo\n', disk: 'one\r\nTWO\r\n', eol: '\r\n' },
  {
    name: 'mostly CRLF, first break LF, over CRLF',
    model: 'one\r\ntwo\r\nthree\r\n',
    disk: 'one\nTWO\r\nthree\r\nfour\r\n',
    eol: '\r\n'
  },
  {
    name: 'one line, first break LF, mostly CRLF',
    model: 'one',
    disk: 'a\nb\r\nc\r\n',
    eol: '\r\n'
  },
  { name: 'lone CRs count toward CRLF', model: 'one\ntwo\n', disk: 'a\rb\rc\n', eol: '\r\n' },
  { name: 'half CRLF stays LF', model: 'one\r\ntwo\r\n', disk: 'a\r\nb\n', eol: '\n' }
])('disk text gives the model the ending a fresh load would: $name', ({ model, disk, eol }) => {
  const { model: textModel, editorInstance } = createEditor(model)
  const freshLoad = monaco.editor.createModel(disk, 'plaintext')
  models.push(freshLoad)

  syncContentUpdate(editorInstance, disk, 'undoable', { diskText: true })

  expect([textModel.getEOL(), freshLoad.getEOL()]).toEqual([eol, eol])
})

it.each([
  { name: 'CRLF to LF', before: 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n', eol: '\n' },
  { name: 'LF to CRLF', before: 'one\ntwo\nthree\nfour\nfive\n', eol: '\r\n' }
])('redoes an undone disk ending switch to the reloaded text: $name', ({ before, eol }) => {
  const after = ['one', 'TWO', 'three', 'four', 'FIVE', 'six', ''].join(eol)
  const reloads = [
    (ed: monaco.editor.IStandaloneCodeEditor) =>
      syncContentUpdate(ed, after, 'undoable', { diskText: true }),
    (ed: monaco.editor.IStandaloneCodeEditor) =>
      syncContentOnMount(ed, after, 'undoable', undefined, { diskText: true })
  ]
  for (const reload of reloads) {
    const { model, editorInstance } = createEditor(before)
    reload(editorInstance)
    model.undo()
    model.undo()
    expect(model.getValue()).toBe(before)
    model.redo()
    model.redo()

    expect(model.getValue()).toBe(after)
  }
})
