// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getModelText,
  replaceModelText,
  syncContentOnMount,
  syncContentUpdate
} from './monaco-content-sync'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'

const BOM = '\uFEFF'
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

function createModel(text: string): monaco.editor.ITextModel {
  const model = monaco.editor.createModel(text, 'plaintext')
  models.push(model)
  return model
}

/** Only the surface the sync reads; edits and undo go to the real Monaco model. */
function hostOf(model: monaco.editor.ITextModel): monaco.editor.IStandaloneCodeEditor {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync only needs the model, view state and undo stops.
  return {
    getModel: () => model,
    saveViewState: () => null,
    pushUndoStop: () => true
  } as unknown as monaco.editor.IStandaloneCodeEditor
}

function typeAtStart(model: monaco.editor.ITextModel, text: string): void {
  model.pushEditOperations([], [{ range: new monaco.Range(1, 1, 1, 1), text }], () => null)
}

describe('a file that starts with a UTF-8 BOM', () => {
  const onDisk = `${BOM}alpha\nbeta\n`

  it('keeps the BOM at the start when text is typed before line 1', () => {
    const model = createModel(onDisk)
    syncContentOnMount(hostOf(model), onDisk)
    typeAtStart(model, 'Z')
    expect(getModelText(model)).toBe(`${BOM}Zalpha\nbeta\n`)
  })

  it.each([
    ['mount', syncContentOnMount],
    ['update', syncContentUpdate]
  ] as const)('does not insert the BOM as text on %s', (_path, sync) => {
    const model = createModel(onDisk)
    sync(hostOf(model), onDisk)
    expect(model.getValue()).toBe('alpha\nbeta\n')
    expect(getModelText(model)).toBe(onDisk)
  })

  it('takes the BOM from the file when the editor first showed an empty model', () => {
    const model = createModel('')
    syncContentUpdate(hostOf(model), onDisk)
    typeAtStart(model, 'Z')
    expect(getModelText(model)).toBe(`${BOM}Zalpha\nbeta\n`)
    expect(model.getValue().includes(BOM)).toBe(false)
  })

  it('follows a BOM added or removed by an external write', () => {
    const model = createModel('alpha\n')
    syncContentUpdate(hostOf(model), `${BOM}alpha\n`)
    expect(getModelText(model)).toBe(`${BOM}alpha\n`)
    syncContentUpdate(hostOf(model), 'alpha\nbeta\n')
    expect(getModelText(model)).toBe('alpha\nbeta\n')
  })

  it('keeps the BOM when an external write changes lines of a BOM file', () => {
    const model = createModel(onDisk)
    syncContentUpdate(hostOf(model), `${BOM}alpha\nbeta\ngamma\n`)
    expect(getModelText(model)).toBe(`${BOM}alpha\nbeta\ngamma\n`)
    syncContentUpdate(hostOf(model), `${BOM}ALPHA\nbeta\ngamma\n`)
    expect(getModelText(model)).toBe(`${BOM}ALPHA\nbeta\ngamma\n`)
    expect(model.getValue().includes(BOM)).toBe(false)
  })

  it('replaces the whole text and keeps the BOM', () => {
    const model = createModel(onDisk)
    replaceModelText(model, `${BOM}gamma\n`, (edit) =>
      model.pushEditOperations([], [edit], () => null)
    )
    expect(getModelText(model)).toBe(`${BOM}gamma\n`)
    expect(model.getValue().includes(BOM)).toBe(false)
  })
})

describe('a file without a BOM', () => {
  it('never gains one', () => {
    const model = createModel('alpha\n')
    syncContentUpdate(hostOf(model), 'alpha\nbeta\n')
    typeAtStart(model, 'Z')
    expect(getModelText(model)).toBe('Zalpha\nbeta\n')
  })
})
