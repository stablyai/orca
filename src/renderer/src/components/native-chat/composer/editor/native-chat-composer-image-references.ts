// Update image chips by id in the current editor or its stored draft when hidden.

import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { appendNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  nativeChatImageRow,
  nativeChatPendingAttachmentSnapshot,
  takeNativeChatPendingAttachment
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import {
  nativeChatPendingAttachmentScope,
  pendingClipboardImages
} from '@/store/native-chat/attachments/native-chat-pending-attachment-scopes'
import {
  imageReferenceInsertion,
  imageReferenceToken,
  withoutImageReference
} from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import { withoutImageReferenceNodes } from '@/store/native-chat/drafts/native-chat-prompt-document-text'

/** A chip for each image after the selection, or after the draft when the editor takes no input. */
export function insertImageReferences(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  ids: readonly string[]
): void {
  if (ids.length === 0) {
    return
  }
  const tokens = ids.map(imageReferenceToken).join(' ')
  if (!input?.insertText || input.disabled) {
    appendNativeChatDraftCache(scopeKey, tokens)
    return
  }
  const { selectionStart, selectionEnd: caret } = input
  // insertText replaces the selection, so a chip goes after selected words.
  if (selectionStart !== caret) {
    input.setSelectionRange(caret, caret)
  }
  const before = input.value.slice(0, caret)
  const after = input.value.slice(caret)
  input.insertText(imageReferenceInsertion(before, after, ids))
}

/** Every chip of an image that left the row; ids are unique, so no other draft holds one. */
export function removeImageReferences(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  attachmentId: string
): void {
  if (input?.removeImageReferences) {
    input.removeImageReferences(attachmentId)
    return
  }
  const { text, document } = readNativeChatComposerDraft(scopeKey)
  const kept = withoutImageReference(text, attachmentId)
  if (kept === text) {
    return
  }
  // A draft left with only the space around its chips is empty, so it is deleted.
  const change =
    kept.trim() === ''
      ? { text: '', document: undefined }
      : { text: kept, document: document && withoutImageReferenceNodes(document, attachmentId) }
  updateNativeChatComposerDraft(scopeKey, change, 'immediate')
}

export function nativeChatImageRowIds(scopeKey: string): string[] {
  return nativeChatImageRow(
    readNativeChatComposerDraft(scopeKey).images,
    nativeChatPendingAttachmentSnapshot(scopeKey)
  ).map(({ id }) => id)
}

/** Remove chips when a pending image leaves without joining the row under its original id. */
export function settlePendingImageReferences<T>(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  run: () => T
): T {
  const waiting = nativeChatPendingAttachmentSnapshot(scopeKey)
  const result = run()
  const row = nativeChatImageRowIds(scopeKey)
  for (const { id } of waiting.filter((chip) => !row.includes(chip.id))) {
    removeImageReferences(scopeKey, input, id)
  }
  return result
}

/** Takes an image still on its way, and its chips with it; undefined when it already went. */
export function takePendingImageWithReferences(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  id: string
): ReturnType<typeof takeNativeChatPendingAttachment> {
  const destination = nativeChatPendingAttachmentScope(scopeKey, id)
  const taken = takeNativeChatPendingAttachment(destination, id)
  if (taken) {
    removeImageReferences(destination, destination === scopeKey ? input : null, id)
  }
  return taken
}

/** Removes an image and every chip of it, whether it is on its way or in the draft. */
export function removeImageWithReferences(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  id: string
): void {
  if (takePendingImageWithReferences(scopeKey, input, id)) {
    if (pendingClipboardImages.has(id)) {
      pendingClipboardImages.set(id, 'removed')
    }
    return
  }
  removeImageReferences(scopeKey, input, id)
  const images = readNativeChatComposerDraft(scopeKey).images
  updateNativeChatComposerDraft(
    scopeKey,
    { images: images.filter((image) => image.id !== id) },
    'immediate'
  )
}
