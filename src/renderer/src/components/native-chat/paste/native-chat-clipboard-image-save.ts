import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { seedCommittedAttachmentImageBlob } from '@/components/editor/document-images/local-image-src-seed'
import { translate } from '@/i18n/i18n'
import { setNativeChatPasteFailure } from '../composer/controls/native-chat-composer-notice'
import { nativeChatLocalAttachmentUnsupportedNotice } from '../attachments/intake/native-chat-attachment-notices'
import { prepareNativeChatSessionAttachmentUpload } from '../attachments/uploads/native-chat-session-attachment-upload'
import type { NativeChatAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { isClipboardReadInterruptedError } from '../../../../../shared/clipboard/clipboard-text'
import { assertClipboardImageByteLengthWithinLimit } from '../../../../../shared/clipboard/clipboard-image'

type ClipboardImageOwner =
  | Extract<NativeChatAttachmentOwner, { kind: 'local' | 'runtime-session' }>
  | { kind: 'remote'; clipboardImageEnvironmentId: string }

export function nativeChatImagePasteFailedNotice(): string {
  return translate('components.native-chat.composer.imagePasteFailed', 'Image paste failed.')
}

export function runtimeHostKnownToLackAttachments(owner: NativeChatAttachmentOwner): boolean {
  if (owner.kind !== 'runtime-session') {
    return false
  }
  const snapshot = readRuntimeHostStatusEntry(owner.environmentId)?.snapshot
  if (
    !snapshot ||
    snapshot.retired ||
    snapshot.verification !== 'verified' ||
    snapshot.transport !== 'ready' ||
    snapshot.pairingRevision !== owner.pairingRevision ||
    !snapshot.status
  ) {
    return false
  }
  return !snapshot.status.capabilities?.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)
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
  owner: ClipboardImageOwner,
  stageLocally = false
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
  if (stageLocally) {
    // Desktop writes to the paste folder (never the local chat store); web holds a browser File.
    return {
      ok: true,
      args: {
        forNativeChatDraft: true,
        ...(isWebClientLocation() ? { forStructuredChat: true } : {})
      }
    }
  }
  const prepared = await prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    return { ...prepared, cause: 'serverTooOld' }
  }
  const { environmentId, ...agentSessionAttachment } = prepared.target
  return { ok: true, args: { runtimeEnvironmentId: environmentId, agentSessionAttachment } }
}

/** IPC cannot clone a Blob, so desktop sends the paste event's picture as bytes. */
async function eventImageBytes(image: Blob): Promise<Uint8Array> {
  assertClipboardImageByteLengthWithinLimit(image.size)
  return new Uint8Array(await image.arrayBuffer())
}

/** `serverTooOld`: the chat's paired server keeps no attachments, so it could never take one. */
export type NativeChatClipboardImageFailureCause = 'serverTooOld' | 'failed'

export type NativeChatClipboardImage = {
  ready?: () => void
  onClipboardInterrupted?: () => void
  clipboardChangeCount?: number
  /** The paste event's picture, saved instead of re-reading the clipboard. */
  eventImage?: Blob
  /** Bytes Orca drew for a notes image. */
  png?: Uint8Array
  fileName?: string
}

/** Save the clipboard image where the owner's agent can read it. Every failure is reported. */
export async function saveNativeChatClipboardImage(
  owner: NativeChatAttachmentOwner,
  report: NativeChatClipboardImage & {
    /** `errorText`: the failure's own words, kept apart from Orca's notice. */
    setNotice: (
      notice: string,
      cause: NativeChatClipboardImageFailureCause,
      errorText?: string
    ) => void
    /** Save locally for staged background upload instead of blocking on a remote upload. */
    stageLocally?: boolean
  }
): Promise<{ status: 'saved'; tempPath: string } | { status: 'failed' | 'transferred' }> {
  if (!ownerAcceptsClipboardImage(owner)) {
    report.setNotice(nativeChatLocalAttachmentUnsupportedNotice(), 'failed')
    return { status: 'failed' }
  }
  try {
    const target = await clipboardImageSaveArgs(owner, report.stageLocally)
    if (!target.ok) {
      report.setNotice(target.notice, target.cause)
      return { status: 'failed' }
    }
    report.ready?.()
    const web = isWebClientLocation()
    const eventImage = report.eventImage
    let args = target.args
    if (report.png) {
      args = {
        ...args,
        png: report.png,
        ...(report.fileName ? { fileName: report.fileName } : {})
      }
    } else if (web && eventImage) {
      args = { ...args, eventImage }
    } else if (eventImage?.type === 'image/png') {
      // The clipboard can change during the await above; save the pasted picture, not a later one.
      args = { ...args, eventImageBytes: await eventImageBytes(eventImage) }
    }
    if (report.clipboardChangeCount !== undefined) {
      args = { ...args, clipboardChangeCount: report.clipboardChangeCount }
    }
    let tempPath = await window.api.ui.saveClipboardImageAsTempFile(args)
    if (!tempPath && args === target.args && eventImage) {
      // A non-PNG event image reads the native clipboard first; if that holds no picture, save the event's own.
      tempPath = await window.api.ui.saveClipboardImageAsTempFile({
        ...target.args,
        eventImageBytes: await eventImageBytes(eventImage)
      })
    }
    if (tempPath) {
      // Seed exact drawn-notes PNG bytes uploaded from desktop (web pastes seed normalized PNG bytes directly).
      if (!web && !report.stageLocally && owner.kind === 'runtime-session' && report.png) {
        seedCommittedAttachmentImageBlob({
          storedPath: tempPath,
          blob: new Blob([new Uint8Array(report.png)], { type: 'image/png' }),
          environmentId: owner.environmentId,
          pairingRevision: owner.pairingRevision
        })
      }
      return { status: 'saved', tempPath }
    }
    // Its chip is dropped, so say why instead of losing the picture silently.
    report.setNotice(nativeChatImagePasteFailedNotice(), 'failed')
    return { status: 'failed' }
  } catch (error) {
    if (report.onClipboardInterrupted && isClipboardReadInterruptedError(error)) {
      report.onClipboardInterrupted()
      return { status: 'transferred' }
    }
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
  paste: NativeChatClipboardImage & {
    besideText: boolean
    canNotify: () => boolean
    setNotice: (notice: string, errorText?: string) => void
    stageLocally?: boolean
  }
): ReturnType<typeof saveNativeChatClipboardImage> {
  return saveNativeChatClipboardImage(owner, {
    ready: paste.ready,
    onClipboardInterrupted: paste.onClipboardInterrupted,
    clipboardChangeCount: paste.clipboardChangeCount,
    eventImage: paste.eventImage,
    stageLocally: paste.stageLocally,
    ...(paste.png
      ? { png: paste.png, ...(paste.fileName ? { fileName: paste.fileName } : {}) }
      : {}),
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
