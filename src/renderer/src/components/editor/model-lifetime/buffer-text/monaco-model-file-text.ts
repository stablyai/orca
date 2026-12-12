import type { editor } from 'monaco-editor'
import {
  BYTE_ORDER_MARK,
  hasByteOrderMark,
  withoutByteOrderMark
} from '../../../../../../shared/text/byte-order-mark'

// Monaco keeps a BOM beside the text and only setValue, which clears undo, changes it; a BOM that changed after load lives here, outside undo history.
const fileByteOrderMarks = new WeakMap<editor.ITextModel, boolean>()

function modelHasByteOrderMark(model: editor.ITextModel): boolean {
  return (
    fileByteOrderMarks.get(model) ?? model.getValueLength(undefined, true) > model.getValueLength()
  )
}

/** File text of the model, with its BOM; an empty model is an empty file. */
export function getModelText(model: editor.ITextModel): string {
  const text = model.getValue()
  return text !== '' && modelHasByteOrderMark(model) ? BYTE_ORDER_MARK + text : text
}

/** `text` as model text, without its BOM; records a BOM that `text` adds or drops. */
export function adoptFileByteOrderMark(model: editor.ITextModel, text: string): string {
  const hasBom = hasByteOrderMark(text)
  if (hasBom !== modelHasByteOrderMark(model)) {
    fileByteOrderMarks.set(model, hasBom)
  }
  return withoutByteOrderMark(text)
}

/** Replace all text in one undoable edit, following a BOM that `text` adds or drops. */
export function replaceModelText(model: editor.ITextModel, text: string): void {
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text: adoptFileByteOrderMark(model, text) }],
    () => null
  )
}

/** setValue detects the BOM again, so a BOM recorded since load no longer applies. */
export function resetModelText(model: editor.ITextModel, text: string): void {
  const eol = model.getEndOfLineSequence()
  model.setValue(text)
  model.setEOL(eol)
  fileByteOrderMarks.delete(model)
}

/** Whether `text` only adds to the end of the model's file text. Never for an empty model: an append keeps its BOM state, not the text's. */
export function extendsModelText(modelText: string, text: string): boolean {
  return modelText !== '' && text.length > modelText.length && text.startsWith(modelText)
}
