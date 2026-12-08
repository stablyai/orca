import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { hasPendingEditorBufferChange } from '../flush/editor-pending-flush'
import { normalizeToModelEol } from '../../model-lifetime/buffer-text/monaco-content-sync'
import { finalLineEnding, openSaveModel, writeSaveTextToBuffer } from './editor-save-text-transform'

export function needsFinalNewline(text: string): boolean {
  return text !== '' && !text.endsWith('\n') && !text.endsWith('\r')
}

export function insertFinalNewlineBeforeSave(
  state: AppState,
  file: OpenFile,
  content: string,
  buffered: string
): string {
  const needsNewline = needsFinalNewline(content)
  const draft = state.editorDrafts[file.id]
  const cleanTransformed =
    content !== buffered &&
    draft === undefined &&
    state.openFiles.find((openFile) => openFile.id === file.id)?.isDirty === false
  if (!needsNewline && !cleanTransformed) {
    return content
  }

  const { model } = openSaveModel(state, file)
  const currentModel = model?.getValue()
  const eol = finalLineEnding(content, model?.getEOL())
  const next = needsNewline ? `${content}${eol}` : content
  const divergedModel =
    model &&
    currentModel !== undefined &&
    normalizeToModelEol(content, model, currentModel) !== currentModel &&
    normalizeToModelEol(buffered, model, currentModel) !== currentModel
  if (
    (draft !== undefined && draft !== content) ||
    hasPendingEditorBufferChange(state, file.id) ||
    divergedModel
  ) {
    return next
  }

  writeSaveTextToBuffer(state, file, next, eol)
  return next
}
