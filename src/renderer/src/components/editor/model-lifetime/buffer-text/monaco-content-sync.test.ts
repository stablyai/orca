// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncContentUpdate } from './monaco-content-sync'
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
