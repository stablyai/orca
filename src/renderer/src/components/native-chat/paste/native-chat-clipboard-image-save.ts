import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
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
    eventImage?: Blob
    discardPreview?: () => void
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
    const eventImage = report.eventImage
    if (eventImage) {
      assertClipboardImageByteLengthWithinLimit(eventImage.size)
    }
    const save = window.api.ui.saveClipboardImageAsTempFile
    let tempPath: string | null
    if (report.png) {
      tempPath = await save({ ...target.args, png: report.png })
    } else if (eventImage && isWebClientLocation()) {
      tempPath = await save({ ...target.args, eventImage })
    } else {
      if (eventImage?.type === 'image/png') {
        const eventImageBytes = new Uint8Array(await eventImage.arrayBuffer())
        const captured = await save({ ...target.args, eventImageBytes })
        if (captured !== null) {
          return { status: 'saved', tempPath: captured }
        }
      }
      // A native rendition need not match the event preview (e.g. an EXIF-oriented JPEG).
      if (eventImage) {
        report.discardPreview?.()
      }
      tempPath = await save(target.args)
    }
    if (tempPath) {
      return { status: 'saved', tempPath }
    }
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
    discardPreview?: () => void
    png?: Uint8Array
  }
): ReturnType<typeof saveNativeChatClipboardImage> {
  return saveNativeChatClipboardImage(owner, {
    ready: paste.ready,
    eventImage: paste.eventImage,
    discardPreview: paste.discardPreview,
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
