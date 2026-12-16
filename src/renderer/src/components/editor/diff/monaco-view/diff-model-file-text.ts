import type { editor } from 'monaco-editor'
import type { RefObject } from 'react'
import {
  hasByteOrderMark,
  withByteOrderMarkOf,
  withoutByteOrderMark
} from '../../../../../../shared/text/byte-order-mark'

/** `text` as the modified model holds it. A BOM typed into a file saved without one stays text. */
export function diffModifiedModelText(savedContent: string, text: string): string {
  return hasByteOrderMark(savedContent) ? withoutByteOrderMark(text) : text
}

/** File text of the modified editor, with the BOM of the file on disk. Diff models hold text
 *  without the BOM: @monaco-editor/react syncs `modified` against BOM-less getValue(), so a BOM
 *  in the prop would be typed into the text. */
export function diffModifiedFileText(
  modifiedEditor: Pick<editor.ICodeEditor, 'getValue'>,
  contentRef: RefObject<{ savedContent: string }>
): string {
  return withByteOrderMarkOf(contentRef.current.savedContent, modifiedEditor.getValue())
}
