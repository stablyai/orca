import { Keyboard } from 'react-native'
import { withoutMarkdownEdits } from '../../files/session-documents/mobile-session-document-read-settlement'
import type { MobileSessionCloseActionsScope } from './mobile-session-close-actions-scope'
import type { DirtyMarkdownDraft } from '../../files/session-documents/session-document-state'
import type { MobileSessionTab } from './mobile-session-tabs'

/** Whether closing `tab` has to ask first, because its words are, or may be, only on this phone. It asks
 *  here, and `close` runs once they are saved or given up, or turn out not to be there. */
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
  const ask = (draft: Omit<DirtyMarkdownDraft, 'tabId' | 'title'>) => {
    Keyboard.dismiss()
    setUnsavedNotes({
      drafts: [{ tabId: tab.id, title: tab.title, ...draft }],
      proceed: () => {
        // Words given up go first, or the closed note would come back as a draft.
        setMarkdownDocs((prev) => withoutMarkdownEdits(prev, tab.id))
        close()
      }
    })
  }
  const asksAboutTyped = () => {
    const doc = markdownDocsRef.current.get(tab.id)
    if (doc?.status !== 'ready' || !doc.isDirty) {
      return false
    }
    ask({ content: doc.localContent, saving: doc.saving })
    return true
  }
  if (asksAboutTyped()) {
    return true
  }
  if (scope.tabApplication.keepsMarkdownDraft(tab.id) === false) {
    return false
  }
  void scope.tabApplication.readKeptMarkdownDraft(tab).then((kept) => {
    if (asksAboutTyped()) {
      return
    }
    if (kept) {
      ask({ content: kept.content, keptOnVersion: kept.baseHash })
    } else {
      close()
    }
  })
  return true
}
