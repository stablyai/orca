// Update image chips by id in the current editor or its stored draft when hidden.

import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { appendNativeChatDraftCache } from '../../drafts/native-chat-draft-views'
import {
  addNativeChatPendingAttachment,
  anchorRestoredNativeChatImageInPending,
  nativeChatImageRow,
  nativeChatPendingAttachmentSnapshot,
  takeNativeChatPendingAttachment
} from '../../attachments/chips/native-chat-pending-attachment-cache'
import {
  nativeChatPendingAttachmentScope,
  pendingClipboardImages
} from '../../attachments/chips/native-chat-pending-attachment-scopes'
import {
  discardStashedImageAttachment,
  stashedImageIds,
  stashPendingImage,
  stashSettledImage,
  takeStashedImagesInRestoreOrder,
  type StashedRemovedImage
} from './native-chat-removed-image-stash'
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
  } else {
    discardStashedImageAttachment(destination, id)
  }
  return taken
}

/** Removes an image and every chip of it, whether it is on its way or in the draft. */
export function removeImageWithReferences(
  scopeKey: string,
  input: NativeChatComposerInput | null,
  id: string
): void {
  discardStashedImageAttachment(scopeKey, id)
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

/** Builds a history-excluded transaction deleting every chip of `attachmentId`. */
export function removeImageReferenceTransaction(
  state: EditorState,
  attachmentId: string
): Transaction {
  const { tr } = state
  state.doc.descendants((node, position) => {
    if (node.type.name === IMAGE_REFERENCE_NODE && node.attrs.attachmentId === attachmentId) {
      // With the space inserted after it, so no gap is left where it sat.
      const from = tr.mapping.map(position)
      const to = from + node.nodeSize
      tr.delete(from, tr.doc.textBetween(to, to + 1) === ' ' ? to + 1 : to)
    }
  })
  // Undo must not bring back a chip whose image is gone.
  return tr.setMeta('addToHistory', false).setMeta(REMOVING_IMAGE_REFERENCES_META, true)
}

/** Deletes every chip of `attachmentId` from a live editor without re-triggering attachment removal. */
export function removeEditorImageReferences(editor: Editor, attachmentId: string): void {
  const tr = removeImageReferenceTransaction(editor.state, attachmentId)
  if (tr.docChanged) {
    editor.view.dispatch(tr)
  }
}

export type ImageReferenceDiff = {
  /** Image ids from `imageRow` whose last inline chip left the document. */
  removed: string[]
  /** Image ids from `restorable` that re-entered the document while absent from `imageRow`. */
  restored: string[]
}

const EMPTY_IDS: ReadonlySet<string> = new Set()
const EMPTY_DIFF: ImageReferenceDiff = { removed: [], restored: [] }

/** Computes image ids removed or restored by any emitted editor update. */
export function diffEditorImageReferences(
  transaction: Transaction,
  after: ProseMirrorNode,
  imageRow: readonly string[],
  restorable: ReadonlySet<string> = EMPTY_IDS
): ImageReferenceDiff {
  if (
    !transaction.docChanged ||
    (imageRow.length === 0 && restorable.size === 0) ||
    transaction.getMeta(REMOVING_IMAGE_REFERENCES_META)
  ) {
    return EMPTY_DIFF
  }
  const row = new Set(imageRow)
  const removed = new Set<string>()
  if (row.size > 0) {
    transaction.before.descendants((node) => {
      if (node.type.name === IMAGE_REFERENCE_NODE) {
        const id = String(node.attrs.attachmentId)
        if (row.has(id)) {
          removed.add(id)
        }
      }
    })
  }
  if (removed.size === 0 && restorable.size === 0) {
    return EMPTY_DIFF
  }
  const restored = new Set<string>()
  after.descendants((node) => {
    if (node.type.name === IMAGE_REFERENCE_NODE) {
      const id = String(node.attrs.attachmentId)
      removed.delete(id)
      if (!row.has(id) && restorable.has(id)) {
        restored.add(id)
      }
    }
  })
  return { removed: [...removed], restored: [...restored] }
}

function stashRemovedImageAttachment(
  scopeKey: string,
  id: string,
  initialRowOrder: readonly string[]
): void {
  const initialIndex = initialRowOrder.indexOf(id)
  const beforeIds = initialIndex === -1 ? [] : initialRowOrder.slice(0, initialIndex)
  const afterIds = initialIndex === -1 ? [] : initialRowOrder.slice(initialIndex + 1)
  const destination = nativeChatPendingAttachmentScope(scopeKey, id)
  const pending = takeNativeChatPendingAttachment(destination, id)
  if (pending) {
    stashPendingImage(destination, pending, afterIds, beforeIds)
    return
  }
  const images = readNativeChatComposerDraft(scopeKey).images
  const image = images.find((item) => item.id === id)
  if (!image) {
    return
  }
  stashSettledImage(scopeKey, image, afterIds, beforeIds)
  updateNativeChatComposerDraft(
    scopeKey,
    { images: images.filter((item) => item.id !== id) },
    'immediate'
  )
}

function restoreStashedImageAttachment(scopeKey: string, entry: StashedRemovedImage): void {
  if (entry.kind === 'pending') {
    addNativeChatPendingAttachment(scopeKey, entry.image, entry.afterIds)
    return
  }
  const images = readNativeChatComposerDraft(scopeKey).images
  if (!images.some((item) => item.id === entry.image.id)) {
    const beforeIndex = entry.afterIds
      .map((afterId) => images.findIndex((item) => item.id === afterId))
      .find((index) => index !== -1)
    const next =
      beforeIndex === undefined
        ? [...images, entry.image]
        : [...images.slice(0, beforeIndex), entry.image, ...images.slice(beforeIndex)]
    updateNativeChatComposerDraft(scopeKey, { images: next }, 'immediate')
    anchorRestoredNativeChatImageInPending(scopeKey, entry)
  }
  // Release the stash lease only after the draft owns the staged path again.
  entry.releaseStagedLease?.()
}

/** Stashes attachments whose last inline chip left in any emitted update, and restores stashed ones whose chip returns. */
export function syncEditorImageReferences(
  scopeKey: string,
  transaction: Transaction,
  after: ProseMirrorNode
): void {
  if (!transaction.docChanged || transaction.getMeta(REMOVING_IMAGE_REFERENCES_META)) {
    return
  }
  const draftImages = readNativeChatComposerDraft(scopeKey).images
  const pending = nativeChatPendingAttachmentSnapshot(scopeKey)
  const restorable = stashedImageIds(scopeKey)
  if (draftImages.length === 0 && pending.length === 0 && restorable.size === 0) {
    return
  }
  const imageRow = nativeChatImageRow(draftImages, pending).map(({ id }) => id)
  const { removed, restored } = diffEditorImageReferences(transaction, after, imageRow, restorable)
  for (const id of removed) {
    stashRemovedImageAttachment(scopeKey, id, imageRow)
  }
  for (const entry of takeStashedImagesInRestoreOrder(scopeKey, restored)) {
    restoreStashedImageAttachment(scopeKey, entry)
  }
}
