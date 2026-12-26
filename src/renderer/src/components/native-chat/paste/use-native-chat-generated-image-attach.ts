import { useCallback } from 'react'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { useNativeChatComposerPaste } from './use-native-chat-composer-paste'
import type { UseNativeChatComposerPasteArgs } from './native-chat-composer-paste-options'
import { ownerAcceptsClipboardImage } from './native-chat-clipboard-image-save'
import { settleNativeChatImageOnlyPending } from '../attachments/chips/use-native-chat-image-only-pending'
import type { NativeChatGeneratedImageBytes } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  nativeChatLocalAttachmentUnsupportedNotice,
  nativeChatWorktreeNotReadyNotice
} from '../attachments/intake/native-chat-attachment-notices'

type PasteParts = Pick<
  ReturnType<typeof useNativeChatComposerPaste>,
  'startImageChip' | 'saveClipboardImage' | 'canPaste'
>

/** A marked notes image Orca drew: a chip like a pasted picture, saved from its own bytes and
 *  never from the clipboard. Resolves its attachment id, or null when it wasn't attached. Posts no
 *  message-box notice of its own: the viewer that asked reports the failure. */
export function useNativeChatGeneratedImageAttach(
  { startImageChip, saveClipboardImage, canPaste }: PasteParts,
  resolveAttachmentOwner: UseNativeChatComposerPasteArgs['resolveAttachmentOwner'],
  scopeKey: string | undefined
): (image: Blob, generated?: NativeChatGeneratedImageBytes) => Promise<string | null> {
  return useCallback(
    async (image: Blob, generated?: NativeChatGeneratedImageBytes): Promise<string | null> => {
      const owner = resolveAttachmentOwner()
      if (!ownerAcceptsClipboardImage(owner)) {
        // The viewer that asked says the image wasn't added; this says why, in its log.
        throw new Error(
          owner.kind === 'not-ready'
            ? (owner.notice ?? nativeChatWorktreeNotReadyNotice())
            : nativeChatLocalAttachmentUnsupportedNotice()
        )
      }
      // Read before the chip starts, so a failed read leaves no pending chip behind.
      // Bytes read ahead let a caller attaching several images start each one at once.
      const png = generated?.png ?? new Uint8Array(await image.arrayBuffer())
      const before = scopeKey ? readNativeChatComposerDraft(scopeKey) : undefined
      const { id: pendingId } = startImageChip(owner, image, {
        deferPreview: false,
        canShow: canPaste
      })
      if (!pendingId) {
        return null
      }
      return settleNativeChatImageOnlyPending(pendingId, async () =>
        (await saveClipboardImage(owner, pendingId, false, undefined, undefined, {
          png,
          fileName: generated?.fileName,
          before
        }))
          ? pendingId
          : null
      )
    },
    [canPaste, resolveAttachmentOwner, saveClipboardImage, scopeKey, startImageChip]
  )
}
