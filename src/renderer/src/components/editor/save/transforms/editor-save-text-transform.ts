import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppStoreApi } from '../queue/editor-save-queue-contract'
import { editorBufferViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { editorTabModelUri } from '../queue/editor-save-disk-precondition'
import {
  flushEditorViewsForSave,
  hasPendingEditorBufferChange
} from '../flush/editor-pending-flush'
import { normalizeToModelEol } from '../../model-lifetime/buffer-text/monaco-content-sync'
import {
  beginProgrammaticContentSync,
  endProgrammaticContentSync
} from '../../model-lifetime/buffer-text/monaco-programmatic-sync'

export function finalLineEnding(text: string, modelEol: string | undefined): '\n' | '\r\n' {
  const lastLf = text.lastIndexOf('\n')
  if (lastLf !== -1) {
    return text[lastLf - 1] === '\r' ? '\r\n' : '\n'
  }
  return modelEol === '\r\n' ? '\r\n' : '\n'
}

function isUniformLineEnding(text: string, eol: '\n' | '\r\n'): boolean {
  return eol === '\n' ? !text.includes('\r') : !/\r(?!\n)|(?<!\r)\n/.test(text)
}

export function openSaveModel(state: AppState, file: OpenFile) {
  const registry = editorModelRegistry.get()
  const modelUri = editorTabModelUri(state, file)
  const model = registry?.editor.getModel(registry.Uri.parse(modelUri))
  return {
    registry,
    modelUri,
    model: model && !model.isDisposed() ? model : undefined
  }
}

/** Mirrors save-time text into a clean tab: the open Monaco model, then the draft the save settles. */
export function writeSaveTextToBuffer(
  state: AppState,
  file: OpenFile,
  text: string,
  eol: '\n' | '\r\n'
): void {
  const { registry, modelUri, model } = openSaveModel(state, file)
  const currentModel = model?.getValue()
  if (registry && model && currentModel !== undefined) {
    const uniformEol = isUniformLineEnding(text, eol)
    const modelText = uniformEol ? text : normalizeToModelEol(text, model, currentModel)
    const modelEol = uniformEol ? eol : model.getEOL()
    const editors = registry.editor.getEditors().filter((editor) => editor.getModel() === model)
    const views = editors.map((editor) => ({
      editor,
      viewState: editor.saveViewState(),
      selections: editor.getSelections()
    }))
    const range = model.getFullModelRange()
    const append = modelText.startsWith(currentModel)
    const end = range.getEndPosition()
    beginProgrammaticContentSync(modelUri)
    try {
      model.pushStackElement()
      if (model.getEOL() !== modelEol) {
        model.pushEOL(
          modelEol === '\r\n'
            ? registry.editor.EndOfLineSequence.CRLF
            : registry.editor.EndOfLineSequence.LF
        )
      }
      model.pushEditOperations(
        [],
        [
          {
            range: append
              ? {
                  startLineNumber: end.lineNumber,
                  startColumn: end.column,
                  endLineNumber: end.lineNumber,
                  endColumn: end.column
                }
              : range,
            text: append ? modelText.slice(currentModel.length) : modelText
          }
        ],
        () => null
      )
      model.pushStackElement()
    } finally {
      endProgrammaticContentSync(modelUri)
    }
    for (const { editor, viewState, selections } of views) {
      if (viewState) {
        editor.restoreViewState(viewState)
      } else if (selections) {
        editor.setSelections(selections)
      }
    }
  }
  state.setEditorDraft(file.id, text)
  state.markFileDirty(file.id, true)
}

export async function adoptEditorSaveText(
  store: AppStoreApi,
  recordId: string,
  before: string,
  after: string,
  beforeAdopt?: () => void
): Promise<string> {
  if (after === before) {
    return after
  }
  const open = new Set(store.getState().openFiles.map((tab) => tab.id))
  const survivor = editorBufferViewIds(store.getState(), recordId).find((id) => open.has(id))
  if (survivor !== undefined) {
    // Flush view-held typing before deciding whether the formatter's input is still current.
    await flushEditorViewsForSave(store.getState, survivor)
    beforeAdopt?.()
    const state = store.getState()
    const draft = state.editorDrafts[survivor]
    if (draft === before) {
      state.setEditorDraft(survivor, after)
    } else if (draft === undefined) {
      // A clean tab has no draft; typing since the flush would have created one.
      const file = state.openFiles.find((tab) => tab.id === survivor)
      const { model } = file ? openSaveModel(state, file) : { model: undefined }
      const modelCurrent =
        !model || normalizeToModelEol(before, model, model.getValue()) === model.getValue()
      if (file && !file.isDirty && modelCurrent && !hasPendingEditorBufferChange(state, survivor)) {
        writeSaveTextToBuffer(state, file, after, finalLineEnding(after, model?.getEOL()))
      }
    }
  }
  return after
}
