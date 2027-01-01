import type { editor, IDisposable } from 'monaco-editor'
import { translate } from '@/i18n/i18n'
import {
  MARKDOWN_REWRAP_COLUMN,
  rewrapMarkdownParagraphsInRange
} from '../markdown-paragraph-rewrap'

const REWRAP_ACTION_ID = 'orca.rewrapMarkdownParagraph'

/** Adds "Rewrap Paragraph" to the Markdown source editor's context menu and command list. */
export function installMonacoMarkdownRewrapAction(
  editorInstance: editor.IStandaloneCodeEditor
): IDisposable {
  return editorInstance.addAction({
    id: REWRAP_ACTION_ID,
    label: translate(
      'components.editor.markdownRewrap.action',
      'Rewrap Paragraph to {{column}} Columns',
      { column: MARKDOWN_REWRAP_COLUMN }
    ),
    precondition: 'editorLangId == markdown && !editorReadonly',
    contextMenuGroupId: '1_modification',
    contextMenuOrder: 9,
    run: (target) => {
      const model = target.getModel()
      const selection = target.getSelection()
      if (!model || !selection) {
        return
      }
      // A selection that stops at the start of a line does not include that line.
      const stopsAtLineStart =
        selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
      const lastLine = selection.endLineNumber - (stopsAtLineStart ? 1 : 0)
      const edits = rewrapMarkdownParagraphsInRange(
        model.getLinesContent(),
        selection.startLineNumber - 1,
        lastLine - 1
      )
      if (edits.length === 0) {
        return
      }
      // Undo stops make one rewrap one undo step.
      target.pushUndoStop()
      target.executeEdits(
        REWRAP_ACTION_ID,
        edits.map((edit) => ({
          range: {
            startLineNumber: edit.startLine + 1,
            startColumn: 1,
            endLineNumber: edit.endLine + 1,
            endColumn: model.getLineMaxColumn(edit.endLine + 1)
          },
          text: edit.lines.join(model.getEOL())
        }))
      )
      target.pushUndoStop()
    }
  })
}
