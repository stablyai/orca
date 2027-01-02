import type { Editor } from '@tiptap/react'

/** Guard lazy mounts against stealing focus; force claims explicit handoffs immediately, and shouldFocus expires pending requests. */
export function autoFocusRichEditor(
  nextEditor: Editor,
  rootEl: HTMLElement | null,
  {
    force = false,
    shouldFocus = () => true,
    position = null
  }: { force?: boolean; shouldFocus?: () => boolean; position?: number | null } = {}
): () => void {
  // Why: Tiptap can recreate the instance before its deferred focus lands, losing explicit handoffs.
  if (force && !nextEditor.isDestroyed && shouldFocus()) {
    // The DOM's own focus() would put the caret at the top until the next frame.
    nextEditor.view.focus()
  }
  const scheduled = nextEditor.state
  let frameId: number | null = requestAnimationFrame(() => {
    frameId = null
    if (nextEditor.isDestroyed || !shouldFocus()) {
      return
    }
    // Why: a late frame (hidden windows paint at 1Hz) must not move a caret the user already placed or typed at.
    const { doc, selection } = nextEditor.state
    if (nextEditor.isFocused && (doc !== scheduled.doc || !selection.eq(scheduled.selection))) {
      return
    }
    const active = document.activeElement
    // Only explicit opens may steal focus from unrelated inputs or dialogs, or from a note on this text.
    const isInNote = active?.closest('.orca-diff-comment-popover, .orca-diff-comment-card') != null
    const canTakeFocus =
      force ||
      active === null ||
      active === document.body ||
      (!isInNote && (rootEl?.contains(active) ?? false))
    if (!canTakeFocus) {
      return
    }
    // Null keeps the restored selection.
    if (position !== null) {
      nextEditor.commands.setTextSelection(position)
    }
    // Not commands.focus(): it focuses a frame later, over a note that took its focus back in between.
    if (!nextEditor.view.hasFocus()) {
      nextEditor.view.focus()
    }
  })
  return () => {
    if (frameId !== null) {
      cancelAnimationFrame(frameId)
      frameId = null
    }
  }
}
