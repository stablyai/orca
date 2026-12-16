import { trackDraftWrite } from './native-chat-composer-draft-persistence'
import { announceNativeChatComposerDraftScope } from './native-chat-composer-draft-broadcast'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'

/** Change only the saved record's owner. Its text and save time stay, so text not saved yet
 * keeps its journal entry and is still replayed. */
export function reownSavedNativeChatComposerDraft(
  scopeKey: string,
  owner: NativeChatComposerDraftOwner
): void {
  const written = nativeChatComposerDraftStorage()
    .update(scopeKey, (stored) => {
      const saved = parseStoredNativeChatComposerDraft(stored)
      // Nothing readable is saved: the load drops an unreadable record anyway.
      return saved ? { ...saved, owner } : null
    })
    .then(
      () => {
        // Another window holding this draft would otherwise write the old owner back.
        announceNativeChatComposerDraftScope(scopeKey)
        return true
      },
      (error: unknown) => {
        // The load still applies the new owner when it lands.
        console.warn('[native-chat-drafts] a moved draft could not be re-owned yet', error)
        return false
      }
    )
  trackDraftWrite(scopeKey, written)
}
