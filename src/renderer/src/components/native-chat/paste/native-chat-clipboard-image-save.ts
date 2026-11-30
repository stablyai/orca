import { stageNativeChatPendingImage } from '../drafts/native-chat-draft-attachment-staging'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { setNativeChatPasteFailure } from '../composer/controls/native-chat-composer-notice'
import { nativeChatLocalAttachmentUnsupportedNotice } from '../attachments/intake/native-chat-attachment-notices'
import { prepareNativeChatSessionAttachmentUpload } from '../attachments/uploads/native-chat-session-attachment-upload'
import type { NativeChatAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { hasNativeChatPendingAttachment } from '../attachments/chips/native-chat-pending-attachment-scopes'

type ClipboardImageOwner =
  | Extract<NativeChatAttachmentOwner, { kind: 'local' | 'runtime-session' }>
  | { kind: 'remote'; clipboardImageEnvironmentId: string }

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
  }
): Promise<
  { status: 'saved'; tempPath: string; preparedPath?: string } | { status: 'empty' | 'failed' }
> {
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
    // Electron IPC cannot clone a Blob; desktop reads the native clipboard instead.
    const eventImage = isWebClientLocation() ? report.eventImage : undefined
    const tempPath = await window.api.ui.saveClipboardImageAsTempFile(
      eventImage ? { ...target.args, eventImage } : target.args
    )
    return tempPath ? { status: 'saved', tempPath } : { status: 'empty' }
  } catch (error) {
    // Report failed saves; silent SSH disconnects would look like a broken paste.
    setNativeChatPasteFailure(
      (notice, errorText) => {
        if (notice !== null) {
          report.setNotice(notice, 'failed', errorText)
        }
      },
      error,
      translate('components.native-chat.composer.imagePasteFailed', 'Image paste failed.')
    )
    return { status: 'failed' }
  }
}

/** With accompanying text, quietly omit image upload on unsupported servers while preserving the text paste. */
export async function saveNativeChatPastedClipboardImage(
  owner: NativeChatAttachmentOwner,
  paste: {
    pendingId: string | null
    besideText: boolean
    canNotify: () => boolean
    canPrepare: () => boolean
    setNotice: (notice: string, errorText?: string) => void
    ready?: () => void
    eventImage?: Blob
  }
): ReturnType<typeof saveNativeChatClipboardImage> {
  const saved = await saveNativeChatClipboardImage(owner, {
    ready: paste.ready,
    eventImage: paste.eventImage,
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
  if (saved.status !== 'saved' || owner.kind !== 'local') {
    return saved
  }
  const { pendingId } = paste
  if (owner.stagingScope) {
    return stageNativeChatPendingImage(owner.stagingScope, pendingId, saved.tempPath)
      ? saved
      : { status: 'empty' }
  }
  if (
    !owner.structuredSessionId ||
    owner.acceptsImages === false ||
    !pendingId ||
    !paste.canPrepare() ||
    !hasNativeChatPendingAttachment(pendingId)
  ) {
    return saved
  }
  const { prepareNativeChatLocalImage } =
    await import('../attachments/intake/native-chat-local-image-preparation')
  const preparedPath = await prepareNativeChatLocalImage(
    saved.tempPath,
    owner.structuredSessionId,
    () => paste.canPrepare() && hasNativeChatPendingAttachment(pendingId)
  )
  return preparedPath ? { ...saved, preparedPath } : saved
}
