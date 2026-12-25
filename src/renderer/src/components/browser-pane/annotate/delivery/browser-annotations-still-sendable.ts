import type { BrowserPageAnnotation } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { isNoteInFlight } from '@/store/slices/diff-comments/notes-send-in-flight'

/** The annotations a prompt was built from can still go: unchanged, not already on their way, and their page still showing in this workspace. */
export function browserAnnotationsStillSendable(
  state: {
    browserTabsByWorktree: Readonly<Record<string, readonly { activePageId?: string | null }[]>>
    browserAnnotationsByPageId: Readonly<Record<string, readonly BrowserPageAnnotation[]>>
  },
  worktreeId: string,
  pageId: string,
  sendable: readonly BrowserPageAnnotation[]
): boolean {
  const pageActive = (state.browserTabsByWorktree[worktreeId] ?? []).some(
    (workspace) => workspace.activePageId === pageId
  )
  const current = new Set(state.browserAnnotationsByPageId[pageId])
  return (
    pageActive &&
    sendable.length > 0 &&
    sendable.every((annotation) => current.has(annotation) && !isNoteInFlight(annotation))
  )
}
