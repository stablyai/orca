import type { EditorOpenResult } from '../types/editor-open-link-intent'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'

export function openRichMarkdownLink(
  actions: Pick<EditorSlice, 'openFileForLink' | 'setPendingMarkdownAnchor'>,
  file: Omit<OpenFile, 'id' | 'isDirty'>,
  anchor: string | null | undefined,
  record?: (view: EditorOpenResult, anchor?: string | null) => void,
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
      record?.(view, anchor)
      if (anchor) {
        actions.setPendingMarkdownAnchor({ fileId: view.fileId, anchor })
      }
    },
    isCurrent
  )
}
