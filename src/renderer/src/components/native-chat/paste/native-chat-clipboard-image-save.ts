import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { seedCommittedAttachmentImageBlob } from '@/components/editor/document-images/local-image-src-seed'
import { setNativeChatPasteFailure } from '../composer/controls/native-chat-composer-notice'
import { nativeChatLocalAttachmentUnsupportedNotice } from '../attachments/intake/native-chat-attachment-notices'
import { prepareNativeChatSessionAttachmentUpload } from '../attachments/uploads/native-chat-session-attachment-upload'
import type { NativeChatAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { assertClipboardImageByteLengthWithinLimit } from '../../../../../shared/clipboard/clipboard-image'

type ClipboardImageOwner =
  | Extract<NativeChatAttachmentOwner, { kind: 'local' | 'runtime-session' }>
  | { kind: 'remote'; clipboardImageEnvironmentId: string }

export function nativeChatImagePasteFailedNotice(): string {
  return translate('components.native-chat.composer.imagePasteFailed', 'Image paste failed.')
}

/** Owners whose attachment path is a file this client can write right now. */
export function ownerAcceptsClipboardImage(
  owner: NativeChatAttachmentOwner
): owner is ClipboardImageOwner {
  return (
    owner.kind === 'local' ||
    owner.kind === 'runtime-session' ||
    (owner.kind === 'remote' && Boolean(owner.clipboardImageEnvironmentId))
  )
}

/** Save locally or in the paired chat store after checking server support. */
async function clipboardImageSaveArgs(
  owner: ClipboardImageOwner
): Promise<
  | { ok: true; args: Parameters<typeof window.api.ui.saveClipboardImageAsTempFile>[0] }
  | { ok: false; notice: string; cause: NativeChatClipboardImageFailureCause }
> {
  if (owner.kind === 'local') {
    return {
      ok: true,
      args: {
        forNativeChatDraft: true,
        ...(owner.structuredSessionId ? { forStructuredChat: true } : {})
      }
    }
  }
  // A terminal-backed chat's agent reads the path from the server's own temp dir, as a terminal paste does.
  if (owner.kind === 'remote') {
    return { ok: true, args: { runtimeEnvironmentId: owner.clipboardImageEnvironmentId } }
  }
  const prepared = await prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    return { ...prepared, cause: 'serverTooOld' }
  }
  const { environmentId, ...agentSessionAttachment } = prepared.target
  return { ok: true, args: { runtimeEnvironmentId: environmentId, agentSessionAttachment } }
}

/** `serverTooOld`: the chat's paired server keeps no attachments, so it could never take one. */
export type NativeChatClipboardImageFailureCause = 'serverTooOld' | 'failed'

/** Save the clipboard image where the owner's agent can read it. Every failure is reported. */
export async function saveNativeChatClipboardImage(
  owner: NativeChatAttachmentOwner,
  report: {
    /** `errorText`: the failure's own words, kept apart from Orca's notice. */
    setNotice: (
      notice: string,
      cause: NativeChatClipboardImageFailureCause,
      errorText?: string
    ) => void
    /** The image has somewhere to go, now that any server it goes to has said it takes one. */
    ready?: () => void
    /** The paste event's picture; saved instead of re-reading the clipboard. */
    eventImage?: Blob
    /** Bytes Orca drew (a notes image), saved in place of any clipboard picture. */
    png?: Uint8Array
  }
): Promise<{ status: 'saved'; tempPath: string } | { status: 'failed' }> {
  if (!ownerAcceptsClipboardImage(owner)) {
    report.setNotice(nativeChatLocalAttachmentUnsupportedNotice(), 'failed')
    return { status: 'failed' }
  }
  try {
    const target = await clipboardImageSaveArgs(owner)
    if (!target.ok) {
      report.setNotice(target.notice, target.cause)
      return { status: 'failed' }
    }
    report.ready?.()
    const web = isWebClientLocation()
    const eventImage = report.eventImage
    // Electron IPC cannot clone a Blob; desktop reads the native clipboard first (notes images send their own PNG bytes).
    let tempPath = await window.api.ui.saveClipboardImageAsTempFile(
      report.png
        ? { ...target.args, png: report.png }
        : web && eventImage
          ? { ...target.args, eventImage }
          : target.args
    )
    // Only seed bytes that this call actually saved; a native desktop clipboard read may hold different bytes than eventImage.
    let savedEventImage: Blob | undefined = web ? eventImage : undefined
    if (!tempPath && !report.png && !web && eventImage) {
      // The native clipboard can hold no picture the event did (another app replaced it, or an unread format): save the event's own.
      assertClipboardImageByteLengthWithinLimit(eventImage.size)
      tempPath = await window.api.ui.saveClipboardImageAsTempFile({
        ...target.args,
        eventImageBytes: new Uint8Array(await eventImage.arrayBuffer())
      })
      savedEventImage = eventImage
    }
    if (tempPath) {
      if (owner.kind === 'runtime-session') {
        const localBlob = report.png
          ? new Blob([new Uint8Array(report.png)], { type: 'image/png' })
          : savedEventImage
        if (localBlob) {
          seedCommittedAttachmentImageBlob({
            storedPath: tempPath,
            blob: localBlob,
            runtimeContext: {
              target: { kind: 'environment', environmentId: owner.environmentId },
              worktreeId: null,
              worktreePath: null,
              expectedEnvironmentPairingRevision: owner.pairingRevision
            },
            access: chatImageAccess()
          })
        }
      }
      return { status: 'saved', tempPath }
    }
    // Its chip is dropped, so say why instead of losing the picture silently.
    report.setNotice(nativeChatImagePasteFailedNotice(), 'failed')
    return { status: 'failed' }
  } catch (error) {
    // Report failed saves; silent SSH disconnects would look like a broken paste.
    setNativeChatPasteFailure(
      (notice, errorText) => {
        if (notice !== null) {
          report.setNotice(notice, 'failed', errorText)
        }
      },
      error,
      nativeChatImagePasteFailedNotice()
    )
    return { status: 'failed' }
  }
}

/** With accompanying text, quietly omit image upload on unsupported servers while preserving the text paste. */
export function saveNativeChatPastedClipboardImage(
  owner: NativeChatAttachmentOwner,
  paste: {
    besideText: boolean
    canNotify: () => boolean
    setNotice: (notice: string, errorText?: string) => void
    ready?: () => void
    eventImage?: Blob
    png?: Uint8Array
  }
): ReturnType<typeof saveNativeChatClipboardImage> {
  return saveNativeChatClipboardImage(owner, {
    ready: paste.ready,
    eventImage: paste.eventImage,
    ...(paste.png ? { png: paste.png } : {}),
    setNotice: (notice, cause, errorText) => {
      if ((cause === 'serverTooOld' && paste.besideText) || !paste.canNotify()) {
        return
      }
      if (errorText) {
        paste.setNotice(notice, errorText)
      } else {
        paste.setNotice(notice)
      }
    }
  })
}
