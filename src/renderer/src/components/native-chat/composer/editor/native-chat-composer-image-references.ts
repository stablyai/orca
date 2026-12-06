// Update image chips by id in the current editor or its stored draft when hidden.

import type { Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { appendNativeChatDraftCache } from '../../drafts/native-chat-draft-views'
import {
  nativeChatImageRow,
  nativeChatPendingAttachmentSnapshot,
  takeNativeChatPendingAttachment
} from '../../attachments/chips/native-chat-pending-attachment-cache'
import {
  nativeChatPendingAttachmentScope,
  pendingClipboardImages
} from '../../attachments/chips/native-chat-pending-attachment-scopes'
import {
  imageReferenceInsertion,
  imageReferenceToken,
  withoutImageReference
} from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import {
  IMAGE_REFERENCE_NODE,
  withoutImageReferenceNodes
} from './native-chat-prompt-document-text'

/** A chip for each image at the caret, or after the draft when the editor takes no input. */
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
  const before = input.value.slice(0, input.selectionStart)
  const after = input.value.slice(input.selectionEnd)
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

const REMOVING_IMAGE_REFERENCES_META = 'nativeChatRemoveImageReferences'

/** Deletes every chip of `attachmentId` from a live editor without re-triggering attachment removal. */
export function removeEditorImageReferences(editor: Editor, attachmentId: string): void {
  const { tr } = editor.state
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === IMAGE_REFERENCE_NODE && node.attrs.attachmentId === attachmentId) {
      // With the space inserted after it, so no gap is left where it sat.
      const from = tr.mapping.map(position)
      const to = from + node.nodeSize
      tr.delete(from, tr.doc.textBetween(to, to + 1) === ' ' ? to + 1 : to)
    }
  })
  // Undo must not bring back a chip whose image is gone.
  if (tr.docChanged) {
    editor.view.dispatch(
      tr.setMeta('addToHistory', false).setMeta(REMOVING_IMAGE_REFERENCES_META, true)
    )
  }
}

/** Notifies `onRemove` for each image in `imageRow` whose last inline chip left in a user edit. */
export function notifyRemovedImageReferences(
  transaction: Transaction,
  after: ProseMirrorNode,
  imageRow: readonly string[],
  onRemove?: (id: string) => void
): void {
  if (!onRemove || imageRow.length === 0 || transaction.getMeta(REMOVING_IMAGE_REFERENCES_META)) {
    return
  }
  const row = new Set(imageRow)
  const removed = new Set<string>()
  transaction.before.descendants((node) => {
    if (node.type.name === IMAGE_REFERENCE_NODE) {
      const id = String(node.attrs.attachmentId)
      if (row.has(id)) {
        removed.add(id)
      }
    }
  })
  if (removed.size === 0) {
    return
  }
  after.descendants((node) => {
    if (node.type.name === IMAGE_REFERENCE_NODE) {
      removed.delete(String(node.attrs.attachmentId))
    }
  })
  for (const id of removed) {
    onRemove(id)
  }
}
