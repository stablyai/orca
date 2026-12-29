import type { editor } from 'monaco-editor'
import {
  beginProgrammaticContentSync,
  endProgrammaticContentSync
} from '../../model-lifetime/buffer-text/monaco-programmatic-sync'
import { normalizeToModelEol } from '../../model-lifetime/buffer-text/monaco-content-sync'
import {
  BYTE_ORDER_MARK,
  hasByteOrderMark,
  withoutByteOrderMark
} from '../../../../../../shared/text/byte-order-mark'

/** Monaco compares the prop to BOM-less getValue(). A typed U+FEFF stays in the text. */
export function diffModelText(text: string, modelHasBom: boolean): string {
  return modelHasBom ? withoutByteOrderMark(text) : text
}

export function diffFileText(
  saved: string | undefined,
  text: string,
  modelHasBom: boolean
): string {
  // An unchanged BOM-only file still owns its marker. Clearing a nonempty file writes zero bytes.
  return modelHasBom && (text !== '' || saved === BYTE_ORDER_MARK) ? BYTE_ORDER_MARK + text : text
}

export function diffModelContents(
  originalContent: string,
  modifiedContent: string,
  savedContent?: string
) {
  const modelHasBom = hasByteOrderMark(savedContent ?? modifiedContent)
  return {
    originalContent,
    modifiedContent,
    modelText: diffModelText(modifiedContent, modelHasBom),
    fileText: (text: string) => diffFileText(savedContent, text, modelHasBom)
  }
}

/** A leading U+FEFF in displayed text is data. Monaco consumes it as metadata during model creation. */
export function restoreDiffLeadingCharacter(model: editor.ITextModel | null, shown: string): void {
  if (!model || !hasByteOrderMark(shown)) {
    return
  }
  const text = model.getValue()
  if (BYTE_ORDER_MARK + text === normalizeToModelEol(shown, model, text)) {
    const key = model.uri.toString()
    beginProgrammaticContentSync(key)
    try {
      model.applyEdits([
        {
          range: { startLineNumber: 1, endLineNumber: 1, startColumn: 1, endColumn: 1 },
          text: BYTE_ORDER_MARK
        }
      ])
    } finally {
      endProgrammaticContentSync(key)
    }
  }
}
