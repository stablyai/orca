// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncContentOnMount, syncContentUpdate } from './monaco-content-sync'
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

it.each([
  { name: 'edits the zone line', edit: (lines: string[]) => lines.with(11, 'L12 edited') },
  {
    name: 'rewrites the zone line and the one after it',
    edit: (lines: string[]) => lines.toSpliced(11, 2, 'A', 'B')
  },
  {
    name: 'edits the first and last lines',
    edit: (lines: string[]) => lines.with(0, 'first').with(29, 'last')
  }
])('keeps a view zone after line 12 in place when a sync $name', ({ edit }) => {
  const lines = Array.from({ length: 30 }, (_, index) => `L${index + 1}`)
  const { model, editorInstance } = createEditor(lines.join('\n'))
  editorInstance.changeViewZones((accessor) => {
    accessor.addZone({
      afterLineNumber: 12,
      heightInPx: 20,
      domNode: document.createElement('div')
    })
  })
  // The zone sits after the one line whose next line starts a zone's height further down.
  const lineHeight = editorInstance.getOption(monaco.editor.EditorOption.lineHeight)
  const zoneLine = (): number | undefined =>
    Array.from({ length: model.getLineCount() - 1 }, (_, index) => index + 1).find(
      (line) =>
        editorInstance.getTopForLineNumber(line + 1) - editorInstance.getTopForLineNumber(line) >
        lineHeight
    )

  const next = edit(lines).join('\n')
  syncContentUpdate(editorInstance, next)

  expect(model.getValue()).toBe(next)
  expect(zoneLine()).toBe(12)
})

it('keeps auto-indented whitespace that typing left pending a trim', () => {
  const { model, editorInstance } = createEditor('    a\nb\nc\nd')
  editorInstance.setPosition({ lineNumber: 1, column: 6 })
  editorInstance.trigger('keyboard', 'type', { text: '\n' })
  expect(model.getValue()).toBe('    a\n    \nb\nc\nd')

  syncContentUpdate(editorInstance, '    a\n    \nb\nc\nD')

  expect(model.getValue()).toBe('    a\n    \nb\nc\nD')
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

it('undoes a disk ending switch as its own step before earlier edits', () => {
  const { model, editorInstance } = createEditor('one\r\ntwo\r\n')
  model.pushEditOperations([], [{ range: new monaco.Range(3, 1, 3, 1), text: 'x' }], () => null)

  syncContentUpdate(editorInstance, 'one\nTWO\nx', 'undoable', { diskText: true })
  expect(model.getValue()).toBe('one\nTWO\nx')
  model.undo()
  expect(model.getValue()).toBe('one\ntwo\nx')
  model.undo()
  expect(model.getValue()).toBe('one\r\ntwo\r\nx')
  model.undo()

  expect(model.getValue()).toBe('one\r\ntwo\r\n')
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

it('takes the disk ending when a retained model remounts', () => {
  const { model, editorInstance } = createEditor('one\r\ntwo\r\n')

  syncContentOnMount(editorInstance, 'one\ntwo\n', 'undoable', undefined, { diskText: true })

  expect(model.getValue()).toBe('one\ntwo\n')
})
