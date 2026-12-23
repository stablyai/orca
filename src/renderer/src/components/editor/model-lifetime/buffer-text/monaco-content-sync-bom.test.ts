// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { withoutByteOrderMark } from '../../../../../../shared/text/byte-order-mark'
import {
  diffFileText,
  diffModelContents,
  diffModelText,
  restoreDiffLeadingCharacter
} from '../../diff/monaco-view/diff-model-file-text'
import {
  afterDiffModelEdit,
  afterEmptyDiffSave,
  type DiffSectionBom
} from '../../diff/sections/diff-section-bom-history'
import { needsFinalNewline } from '../../save/transforms/editor-final-newline'
import { byteOrderMarkRichEditing } from '../../markdown/source-scanning/markdown-frontmatter'
import { syncContentOnMount, syncContentUpdate } from './monaco-content-sync'
import { getModelText, replaceModelText } from './monaco-model-file-text'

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

/** A real model, created the way the editor library seeds it from file text. */
function openModel(text: string): {
  model: monaco.editor.ITextModel
  host: monaco.editor.IStandaloneCodeEditor
} {
  const model = monaco.editor.createModel(text, 'plaintext')
  models.push(model)
  const host = monaco.editor.create(document.createElement('div'), { model })
  editors.push(host)
  return { model, host }
}

function typeAt(model: monaco.editor.ITextModel, line: number, column: number, text: string) {
  const range = new monaco.Range(line, column, line, column)
  model.pushEditOperations([], [{ range, text }], () => null)
}

describe('a file that starts with a UTF-8 BOM', () => {
  const onDisk = `${BOM}alpha\nbeta\n`

  it.each([
    ['mount', syncContentOnMount],
    ['update', syncContentUpdate]
  ] as const)('keeps the BOM first when typing at line 1 after %s sync', (_path, sync) => {
    const { model, host } = openModel(onDisk)
    sync(host, onDisk)
    typeAt(model, 1, 1, 'Z')
    expect(getModelText(model)).toBe(`${BOM}Zalpha\nbeta\n`)
    expect(model.getValue()).toBe('Zalpha\nbeta\n')
  })

  it('treats an echo of the emitted text as unchanged, keeping undo', () => {
    const { model, host } = openModel(onDisk)
    typeAt(model, 1, 1, 'Z')
    const version = model.getVersionId()
    syncContentUpdate(host, getModelText(model))
    expect(model.getVersionId()).toBe(version)
    expect(model.canUndo()).toBe(true)
  })

  it('applies external writes without moving the BOM into the text', () => {
    const { model, host } = openModel(onDisk)
    syncContentUpdate(host, `${BOM}gamma\nbeta\n`)
    syncContentUpdate(host, `${BOM}gamma\nbeta\ndelta\n`)
    expect(getModelText(model)).toBe(`${BOM}gamma\nbeta\ndelta\n`)
    expect(model.getValue()).toBe('gamma\nbeta\ndelta\n')
  })

  it.each([
    ['drops', onDisk, 'alpha\nbeta\ngamma\n'],
    ['adds', 'alpha\nbeta\n', `${BOM}alpha\nbeta\ngamma\n`]
  ])('keeps undo when an external write %s the BOM', (_change, before, after) => {
    const { model, host } = openModel(before)
    syncContentUpdate(host, after)
    expect(getModelText(model)).toBe(after)
    expect(model.getValue()).toBe('alpha\nbeta\ngamma\n')
    expect(model.canUndo()).toBe(true)
    model.undo()
    expect(model.getValue()).toBe('alpha\nbeta\n')
  })

  it.each([
    ['drops', onDisk, 'alpha\nbeta\n'],
    ['adds', 'alpha\nbeta\n', onDisk]
  ])('leaves the text alone when an external write only %s the BOM', (_change, before, after) => {
    const { model, host } = openModel(before)
    const version = model.getVersionId()
    syncContentUpdate(host, after)
    expect(getModelText(model)).toBe(after)
    expect(model.getVersionId()).toBe(version)
  })

  it('keeps the BOM and undo when a rich markdown edit lands at the start', () => {
    const { model } = openModel(onDisk)
    const richEditing = byteOrderMarkRichEditing(onDisk)
    // The rich editor edits the text after the BOM, so typing at its start lands after it.
    expect(richEditing?.body).toBe('alpha\nbeta\n')
    const commit = richEditing?.join('Zalpha\nbeta\n') ?? ''
    replaceModelText(model, commit)
    expect(getModelText(model)).toBe(`${BOM}Zalpha\nbeta\n`)
    expect(model.getValue()).toBe('Zalpha\nbeta\n')
    expect(model.canUndo()).toBe(true)
  })

  it('saves an empty file once all text is deleted', () => {
    const { model } = openModel(onDisk)
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: '' }], () => null)
    expect(getModelText(model)).toBe('')
  })

  it.each([
    ['an emptied', onDisk],
    ['a BOM-only', BOM]
  ])('takes no BOM from %s model when a write without one fills it', (_state, before) => {
    const { model, host } = openModel(before)
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: '' }], () => null)
    syncContentUpdate(host, 'abc\n')
    expect(getModelText(model)).toBe('abc\n')
  })

  it('leaves a file that holds only a BOM unchanged on open', () => {
    const { model, host } = openModel(BOM)
    const version = model.getVersionId()
    syncContentOnMount(host, BOM)
    syncContentUpdate(host, BOM)
    expect(model.getVersionId()).toBe(version)
  })

  it('adds no final newline to a file that holds only a BOM', () => {
    expect(needsFinalNewline(BOM)).toBe(false)
  })
})

describe('a file without a BOM', () => {
  it('keeps a typed U+FEFF at the start when a write replaces the text', () => {
    const { model, host } = openModel('alpha\n')
    typeAt(model, 1, 1, BOM)
    syncContentUpdate(host, `${BOM}gamma\n`)
    expect(getModelText(model)).toBe(`${BOM}gamma\n`)
  })
})

/** The Changes view's modified model, created from the DiffEditor prop. */
function openDiffModel(fileText: string): monaco.editor.ITextModel {
  const model = monaco.editor.createModel(withoutByteOrderMark(fileText), 'plaintext')
  models.push(model)
  return model
}

/** What the Changes view emits after an edit. */
function changesText(diffModel: monaco.editor.ITextModel, shownFileText: string): string {
  return diffModelContents('', shownFileText, shownFileText).fileText(diffModel.getValue())
}

describe('typing in Changes for a BOM file', () => {
  it('keeps the BOM and the Edit model undo history', () => {
    const onDisk = `${BOM}alpha\nbeta\n`
    const { model: editModel, host } = openModel(onDisk)
    typeAt(editModel, 2, 1, 'E')
    const draft = getModelText(editModel)
    const diffModel = openDiffModel(draft)
    typeAt(diffModel, 1, 1, 'Z')
    const emitted = changesText(diffModel, draft)
    // @monaco-editor/react's echo of the draft must match getValue(), or it would edit the text again.
    expect(withoutByteOrderMark(emitted)).toBe(diffModel.getValue())
    expect(Buffer.from(emitted, 'utf8').subarray(0, 3).toString('hex')).toBe('efbbbf')

    syncContentUpdate(host, emitted)
    expect(getModelText(editModel)).toBe(`${BOM}Zalpha\nEbeta\n`)
    // A BOM mismatch here would take setValue, which clears undo.
    expect(editModel.canUndo()).toBe(true)
  })

  it('saves an empty file once all text is deleted, as Edit does', () => {
    const diffModel = openDiffModel(`${BOM}alpha\n`)
    diffModel.setValue('')
    expect(changesText(diffModel, `${BOM}alpha\n`)).toBe('')
  })

  it.each([`${BOM}a${BOM}b\n`, `a${BOM}b\n`])('keeps a U+FEFF inside the text of %j', (onDisk) => {
    const { model: editModel, host } = openModel(onDisk)
    const diffModel = openDiffModel(onDisk)
    typeAt(diffModel, 2, 1, 'Z')
    const emitted = changesText(diffModel, onDisk)
    expect(emitted).toBe(`${onDisk}Z`)
    syncContentUpdate(host, emitted)
    expect(getModelText(editModel)).toBe(`${onDisk}Z`)
    expect(editModel.canUndo()).toBe(true)
  })
})

describe('combined diff file text', () => {
  it.each(['before', 'after'])(
    'preserves the redo marker when an empty save finishes %s redo',
    (completion) => {
      const model = openDiffModel(`${BOM}alpha`)
      let state: DiffSectionBom = { present: true }
      model.onDidChangeContent((event) => {
        state = afterDiffModelEdit(
          state,
          model.id,
          model.getAlternativeVersionId(),
          model.getValue(),
          event
        )
      })
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: '' }], () => null)
      model.pushStackElement()
      typeAt(model, 1, 1, 'beta')
      model.undo()
      const written = { modelId: model.id, emptyVersion: model.getAlternativeVersionId() }
      if (completion === 'after') {
        model.redo()
      }
      state = afterEmptyDiffSave(state, written, model.getValue())
      if (completion === 'before') {
        model.redo()
      }
      expect(diffFileText('', model.getValue(), state.present)).toBe('\uFEFFbeta')
      model.undo()
      typeAt(model, 1, 1, 'fresh')
      expect(diffFileText('', model.getValue(), state.present)).toBe('fresh')
    }
  )

  it.each(['remounted', 'edited again'])(
    'starts plain when an empty save catches up with an empty draft that was %s',
    (scenario) => {
      const model = openDiffModel('')
      const written = { modelId: model.id, emptyVersion: model.getAlternativeVersionId() }
      typeAt(model, 1, 1, 'b')
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: '' }], () => null)
      const draft = scenario === 'remounted' ? openDiffModel('') : model
      const state = afterEmptyDiffSave(
        {
          present: true,
          cleared: { modelId: model.id, emptyVersion: model.getAlternativeVersionId() }
        },
        scenario === 'remounted'
          ? { modelId: draft.id, emptyVersion: draft.getAlternativeVersionId() }
          : written,
        draft.getValue()
      )
      typeAt(draft, 1, 1, 'fresh')
      expect(diffFileText('', draft.getValue(), state.present)).toBe('fresh')
    }
  )

  it('keeps a literal U+FEFF editable after saving it at the start of a plain file', () => {
    const model = openDiffModel('alpha')
    typeAt(model, 1, 1, BOM)
    const saved = diffFileText('alpha', model.getValue(), false)
    expect(saved).toBe('\uFEFFalpha')
    expect(diffModelText(saved, false)).toBe('\uFEFFalpha')
    model.undo()
    expect(diffFileText(saved, model.getValue(), false)).toBe('alpha')
  })

  it('keeps a second U+FEFF alongside the file marker through model creation', () => {
    const disk = '\uFEFF\uFEFFalpha'
    const shown = diffModelText(disk, true)
    const model = monaco.editor.createModel(shown, 'plaintext')
    models.push(model)
    restoreDiffLeadingCharacter(model, shown)
    expect(diffFileText(disk, model.getValue(), true)).toBe('\uFEFF\uFEFFalpha')
  })
})
