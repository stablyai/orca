// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

type SyncPath = 'update' | 'mount'
const SYNC_PATHS: SyncPath[] = ['update', 'mount']

function syncDiskText(
  path: SyncPath,
  editorInstance: monaco.editor.IStandaloneCodeEditor,
  disk: string,
  adoptLineEnding: boolean
): void {
  if (path === 'update') {
    syncContentUpdate(editorInstance, disk, 'undoable', { adoptLineEnding })
  } else {
    syncContentOnMount(editorInstance, disk, 'undoable', undefined, { adoptLineEnding })
  }
}

function typeAtEnd(model: monaco.editor.ITextModel): void {
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange().collapseToEnd(), text: 'x' }],
    () => null
  )
}

describe.each(SYNC_PATHS)('disk text synced on %s', (path) => {
  it.each([
    { name: 'LF into a CRLF model', model: 'one\r\ntwo\r\n', disk: 'one\ntwo\n', eol: '\n' },
    { name: 'CRLF into an LF model', model: 'one\ntwo\n', disk: 'one\r\ntwo\r\n', eol: '\r\n' },
    {
      name: 'LF with other lines into a CRLF model',
      model: 'one\r\ntwo\r\n',
      disk: 'one\nTWO\nthree\n',
      eol: '\n'
    },
    {
      name: 'mostly CRLF that starts with an LF into a CRLF model',
      model: 'one\r\ntwo\r\nthree\r\n',
      disk: 'one\ntwo\r\nthree\r\nfour\r\n',
      eol: '\r\n'
    },
    {
      name: 'mostly LF that starts with a CRLF into an LF model',
      model: 'one\ntwo\nthree\n',
      disk: 'one\r\ntwo\nthree\nfour\n',
      eol: '\n'
    },
    {
      name: 'mixed text into a one-line model, which takes the first break',
      model: 'one',
      disk: 'one\r\ntwo\nthree\nfour\n',
      eol: '\r\n'
    },
    {
      name: 'text with no line break into a CRLF model',
      model: 'one\r\ntwo',
      disk: 'one',
      eol: '\r\n'
    }
  ])('takes the file ending on a clean sync: $name', ({ model: initial, disk, eol }) => {
    const { model, editorInstance } = createEditor(initial)

    syncDiskText(path, editorInstance, disk, true)

    expect(model.getEOL()).toBe(eol)
    expect(model.getValue()).toBe(disk.replace(/\r\n|\r|\n/g, eol))
  })

  it('keeps the model ending when the text is not from a clean tab', () => {
    const { model, editorInstance } = createEditor('one\r\ntwo\r\n')

    syncDiskText(path, editorInstance, 'one\nTWO\n', false)

    expect(model.getEOL()).toBe('\r\n')
    expect(model.getValue()).toBe('one\r\nTWO\r\n')
  })

  it('undoes the ending as its own step and leaves earlier undo history valid', () => {
    const { model, editorInstance } = createEditor('one\r\ntwo\r\n')
    typeAtEnd(model)

    syncDiskText(path, editorInstance, 'one\ntwo\nx', true)
    expect(model.getValue()).toBe('one\ntwo\nx')
    model.undo()
    expect(model.getValue()).toBe('one\r\ntwo\r\nx')
    model.undo()

    expect(model.getValue()).toBe('one\r\ntwo\r\n')
  })
})
