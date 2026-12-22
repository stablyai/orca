import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from './native-chat-composer-draft-removal'
import { waitForNativeChatDraftLoadAttempts } from './native-chat-composer-draft-load'
import {
  deferredRemovals,
  load,
  records,
  type NativeChatDraftPosition
} from './native-chat-composer-draft-memory'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import {
  moveNativeChatPendingAttachments,
  nativeChatPendingAttachmentSnapshot
} from '../attachments/chips/native-chat-pending-attachment-cache'
import {
  readNativeChatReplyTarget,
  setNativeChatReplyTarget
} from '../composer/reply/native-chat-reply-target'
import { moveDictationDraft } from '../../dictation/dictation-composer-registry'
import { nativeChatPastedTextOperations } from '../paste/native-chat-pasted-text-reference'
import {
  hasNativeChatStagedFiles,
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft
} from './native-chat-draft-attachment-staging'

function hasDraftOrAttachments(scope: string): boolean {
  return (
    records.has(scope) ||
    hasNativeChatStagedFiles(scope) ||
    nativeChatPendingAttachmentSnapshot(scope).length > 0
  )
}

/** An ordinary shell can move during startup. Any saved draft follows once the read finishes. */
export function canMoveNativeChatPaneDraft(scope: string, showingChat: boolean): boolean {
  return (
    (load.hydrated && !load.gaveUp) ||
    (!showingChat && !hasDraftOrAttachments(scope) && !readNativeChatReplyTarget(scope))
  )
}

function movePendingText(from: string, to: string): void {
  moveDictationDraft(from, to)
  for (const operation of nativeChatPastedTextOperations.values()) {
    if (operation.scopeKey === from) {
      operation.scopeKey = to
    }
  }
}

export function moveNativeChatPaneDraft(from: string, to: string): void {
  if (!load.hydrated) {
    void waitForNativeChatDraftLoadAttempts().then(() => moveNativeChatPaneDraft(from, to))
    return
  }
  const reply = readNativeChatReplyTarget(from)
  if (reply) {
    setNativeChatReplyTarget(to, reply)
  } else if (!hasDraftOrAttachments(from)) {
    // An ordinary shell has no draft to delete or persist.
    movePendingText(from, to)
    return
  }
  moveNativeChatComposerDraft(from, to, records.get(from)?.owner)
}

/** Transfer the live draft synchronously; storage acknowledgement only governs source cleanup. */
export function moveNativeChatComposerDraft(
  sourceScope: string,
  destinationScope: string,
  owner?: NativeChatComposerDraftOwner,
  position?: (draft: NativeChatComposerDraft) => NativeChatDraftPosition
): void {
  if (sourceScope === destinationScope) {
    return
  }
  const source = readNativeChatComposerDraft(sourceScope)
  moveNativeChatStagedFiles(sourceScope, destinationScope)
  moveNativeChatPendingAttachments(sourceScope, destinationScope)
  movePendingText(sourceScope, destinationScope)
  if (source.text !== '' || source.images.length > 0) {
    const durable = appendToNativeChatComposerDraft(destinationScope, source, owner, position)
    const destination = records.get(destinationScope)
    if (!durable && destination) {
      deferredRemovals.set(sourceScope, { destinationScope, savedAt: destination.savedAt })
    }
  }
  reconcileNativeChatStagedDraft(destinationScope, records.get(destinationScope))
  deleteNativeChatComposerDraft(sourceScope)
}
