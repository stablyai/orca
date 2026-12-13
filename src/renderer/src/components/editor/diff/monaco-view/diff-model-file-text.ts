import type { editor } from 'monaco-editor'
import type { RefObject } from 'react'
import { withByteOrderMarkOf } from '../../../../../../shared/text/byte-order-mark'

/** File text of the modified editor, with the BOM of the file text it shows. Diff models hold text
 *  without the BOM: @monaco-editor/react syncs `modified` against BOM-less getValue(), so a BOM
 *  in the prop would be typed into the text. */
export function diffModifiedFileText(
  modifiedEditor: Pick<editor.ICodeEditor, 'getValue'>,
  contentRef: RefObject<{ modifiedContent: string }>
): string {
  return withByteOrderMarkOf(contentRef.current.modifiedContent, modifiedEditor.getValue())
}
