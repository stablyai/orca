import {
  installNativeChatDraftRecord,
  isNativeChatMemoryOnlyDraft,
  load,
  records
} from './native-chat-composer-draft-memory'
import { currentDraftScope } from './native-chat-launch-draft-source'
import { sameDraftOwner } from './native-chat-composer-draft-comparison'
import { persistNativeChatComposerDraft } from './native-chat-composer-draft-persistence'
import { reownSavedNativeChatComposerDraft } from './native-chat-composer-draft-saved-owner'
import type { NativeChatComposerDraftOwner } from './native-chat-composer-draft-storage'
import { reownNativeChatPendingAttachments } from '../attachments/native-chat-pending-attachment-cache'

/** A moved chat's draft is owned by its new workspace, so removing the old one keeps it. */
export function reownNativeChatComposerDraft(
  scopeKey: string,
  owner: NativeChatComposerDraftOwner
): void {
  scopeKey = currentDraftScope(scopeKey)
  // An image still saving appends under its own owner, which may come before any draft exists.
  reownNativeChatPendingAttachments(scopeKey, owner)
  if (!load.hydrated) {
    // The saved draft isn't in memory yet: the load applies the new owner when it lands.
    load.reownsBeforeLoad.set(scopeKey, owner)
  }
  const current = records.get(scopeKey)
  if (!current) {
    // A saved draft not loaded yet keeps its new owner even if the window closes before the load.
    if (!load.hydrated && !isNativeChatMemoryOnlyDraft(scopeKey)) {
      reownSavedNativeChatComposerDraft(scopeKey, owner)
    }
    return
  }
  if (sameDraftOwner(current.owner, owner)) {
    return
  }
  installNativeChatDraftRecord(scopeKey, { ...current, owner })
  if (isNativeChatMemoryOnlyDraft(scopeKey)) {
    return
  }
  if (!load.hydrated && !load.editedBeforeLoad.has(scopeKey)) {
    // Memory may hold only appended text whose save is still pending. Change just the saved
    // owner; the load merges the text and saves it whole under the new owner.
    reownSavedNativeChatComposerDraft(scopeKey, owner)
    return
  }
  persistNativeChatComposerDraft(scopeKey, 'immediate')
}
