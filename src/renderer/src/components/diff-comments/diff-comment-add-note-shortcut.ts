import type { editor as monacoEditor, Selection } from 'monaco-editor'
// Why: a value import of 'monaco-editor' here would evaluate Monaco ahead of its NLS pack
// (see monaco-nls-import-order.test.ts); the enum module carries no localized labels.
import { EditorOption } from 'monaco-editor/esm/vs/editor/common/standalone/standaloneEnums.js'
import { installEditorAddReviewNoteShortcut } from '../editor/commands/editor-shortcuts'
import { focusReviewNoteDraft } from '../editor/commands/review-note-dictation'
import { getDiffCommentPopoverTop } from './diff-comment-popover-position'
import {
  clampFocusLineToCommentable,
  getSelectionAnchorFocus,
  orderLineRange,
  toDiffCommentLineTarget,
  type DiffCommentLineTarget
} from './diff-comment-line-range'

// The hover-only add button needs a keyboard path; editor selection supplies multiline anchors.

type AddNoteShortcutEditor = Pick<
  monacoEditor.ICodeEditor,
  | 'getContainerDomNode'
  | 'getModel'
  | 'getOption'
  | 'getScrollTop'
  | 'getSelection'
  | 'getTopForLineNumber'
>

export function resolveDiffCommentShortcutTarget(
  selection: Selection | null,
  commentableLineSet: ReadonlySet<number> | null
): DiffCommentLineTarget | null {
  if (!selection) {
    return null
  }
  const { anchorLine, focusLine } = getSelectionAnchorFocus(selection)
  if (commentableLineSet !== null && !commentableLineSet.has(anchorLine)) {
    return null
  }
  return toDiffCommentLineTarget(
    orderLineRange(
      anchorLine,
      clampFocusLineToCommentable(anchorLine, focusLine, commentableLineSet)
    )
  )
}

export function installDiffCommentAddNoteShortcut({
  editor,
  commentableLineSet,
  isComposerOpen,
  onOpenComposer
}: {
  editor: AddNoteShortcutEditor
  commentableLineSet: ReadonlySet<number> | null
  isComposerOpen: () => boolean
  onOpenComposer: (args: { lineNumber: number; startLine?: number; top: number }) => void
}): () => void {
  const editorDomNode = editor.getContainerDomNode()
  return installEditorAddReviewNoteShortcut(editorDomNode, () => {
    // The open composer owns this chord; reopening at the editor selection would move the user’s draft.
    if (isComposerOpen()) {
      focusReviewNoteDraft(editorDomNode)
      return true
    }
    const target = resolveDiffCommentShortcutTarget(editor.getSelection(), commentableLineSet)
    if (!target) {
      return false
    }
    const lineHeight = editor.getOption(EditorOption.lineHeight)
    const top = getDiffCommentPopoverTop(editor, target.lineNumber, lineHeight)
    if (top == null) {
      return false
    }
    onOpenComposer({ ...target, top })
    return true
  })
}
