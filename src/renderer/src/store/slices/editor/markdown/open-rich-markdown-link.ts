import type { MarkdownLinkHistory } from '../types/editor-files-slice'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'

export function openRichMarkdownLink(
  actions: Pick<EditorSlice, 'openFileForLink' | 'setPendingMarkdownAnchor'>,
  file: Omit<OpenFile, 'id' | 'isDirty'>,
  anchor: string | null | undefined,
  record?: MarkdownLinkHistory,
  isCurrent?: () => boolean
) {
  // A proposed tab can be refused or replaced. Only the shown view owns the jump.
  return actions.openFileForLink(
    file,
    { preview: false },
    null,
    (view) => {
      if (!view || (isCurrent && !isCurrent())) {
        return
      }
      // Only a successful heading reveal creates a jump within the same view.
      const recordOnReveal = record?.(view) === 'same-view'
      if (anchor) {
        actions.setPendingMarkdownAnchor({ fileId: view.fileId, anchor, recordOnReveal })
      }
    },
    isCurrent
  )
}
