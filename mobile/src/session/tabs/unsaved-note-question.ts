import { Keyboard } from 'react-native'
import { withoutMarkdownEdits } from '../../files/session-documents/mobile-session-document-read-settlement'
import type { MobileSessionCloseActionsScope } from './mobile-session-close-actions-scope'
import type { MobileSessionTab } from './mobile-session-tabs'

/** Whether closing `tab` has to ask first, because its words are only on this phone. It asks here, and
 *  `close` runs once they are saved or given up. */
export function asksAboutUnsavedNote(
  scope: Pick<MobileSessionCloseActionsScope, 'documents' | 'tabApplication'>,
  tab: MobileSessionTab,
  close: () => void
): boolean {
  if (tab.type !== 'markdown') {
    return false
  }
  const { markdownDocsRef, setMarkdownDocs, setDiscardMarkdownTarget, setUnsavedNotes } =
    scope.documents
  // An orphaned markdown draft tab no longer exists on the host; confirm discard instead of a doomed close RPC.
  if (scope.tabApplication.orphanedMarkdownTabIdsRef.current.has(tab.id)) {
    setDiscardMarkdownTarget(tab)
    return true
  }
  const doc = markdownDocsRef.current.get(tab.id)
  if (doc?.status !== 'ready' || !doc.isDirty) {
    return false
  }
  Keyboard.dismiss()
  setUnsavedNotes({
    drafts: [{ tabId: tab.id, title: tab.title, content: doc.localContent }],
    proceed: () => {
      // Words given up go first, or the closed note would come back as a draft.
      setMarkdownDocs((prev) => withoutMarkdownEdits(prev, tab.id))
      close()
    }
  })
  return true
}
