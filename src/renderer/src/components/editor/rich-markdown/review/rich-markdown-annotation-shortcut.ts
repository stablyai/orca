import type { KeyHandlerContext } from '../commands/rich-markdown-key-handler-context'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { dictateReviewNote } from '../../commands/review-note-dictation'

export function handleRichMarkdownAddReviewNoteShortcut(
  ctx: KeyHandlerContext,
  event: KeyboardEvent
): boolean {
  const dictate = editorShortcutMatches('editor.dictateReviewNote', event)
  if (!dictate && !editorShortcutMatches('editor.addReviewNote', event)) {
    return false
  }
  // Ignore held chords; mounted composers consume repeats through installOpenDraftAddReviewNoteGuard.
  if (event.repeat) {
    return false
  }
  // Read the live ProseMirror selection after flushing pending mouse selection; consume only if a composer opens or its draft survives.
  const open = (): boolean => ctx.openAnnotationPopoverRef.current(true)
  if (!(dictate ? dictateReviewNote(event, open) : open())) {
    return false
  }
  event.preventDefault()
  return true
}
