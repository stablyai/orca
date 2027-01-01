import { copiesOnlyFiles } from '@/lib/clipboard/copied-file-labels'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import {
  clipboardEventImageFile,
  clipboardEventPromptText
} from '#shared/native-chat/input/composer/native-chat-clipboard-event'
import type { ClipboardPasteImageProbe } from '#shared/clipboard/clipboard-paste-content'
import {
  nativeChatLocalAttachmentUnsupportedNotice,
  nativeChatWorktreeNotReadyNotice
} from '../attachments/intake/native-chat-attachment-notices'
import { withPastedLinks } from './native-chat-pasted-links'

/** Accept native pane clipboard events and React synthetic events. */
export type ClipboardEventLike = {
  clipboardData: DataTransfer | null
  preventDefault: () => void
  defaultPrevented: boolean
}

/** Use drop-style resolution only when every copied file has a local path and text contains labels alone. */
export function clipboardEventCopiedFilePaths(event: ClipboardEventLike): string[] {
  const fs = window.api?.fs
  // The web fallback proxy fabricates methods absent from the concrete namespace.
  const getPathForFile = fs && 'getPathForFile' in fs ? fs.getPathForFile : undefined
  if (!getPathForFile) {
    return []
  }
  // Read files only once a path can resolve; Chromium encodes clipboard bitmaps synchronously here.
  const files = Array.from(event.clipboardData?.files ?? [])
  if (files.length === 0) {
    return []
  }
  const paths: string[] = []
  for (const file of files) {
    let path = ''
    try {
      path = getPathForFile(file)
    } catch {
      // A pasted bitmap has no file behind it.
    }
    if (!path) {
      return []
    }
    paths.push(path)
  }
  return copiesOnlyFiles(event.clipboardData?.getData('text/plain') ?? '', paths) ? paths : []
}

function webClipboardImages(data: DataTransfer | null): File | File[] | null {
  if (!data) {
    return null
  }
  let first: File | null = null
  let batch: File[] | undefined
  for (const item of data.items) {
    const file = item.type.startsWith('image/') ? item.getAsFile() : null
    if (!file) {
      continue
    }
    if (first) {
      batch ??= [first]
      batch.push(file)
    } else {
      first = file
    }
  }
  return batch ?? first
}

export function clipboardEventPasteContent(event: ClipboardEventLike, web: boolean) {
  const images = web ? webClipboardImages(event.clipboardData) : clipboardEventImageFile(event)
  const text = clipboardEventPastedText(event, images !== null)
  // Rich-text copies can include multiple renditions of the same content.
  return { images: text && Array.isArray(images) ? images[0] : images, text }
}

export function selectClipboardImagePaste(
  owner: NativeChatAttachmentOwner,
  images: File | File[]
):
  | { kind: 'notice'; notice: string }
  | { kind: 'files'; files: File[] }
  | { kind: 'clipboard'; images: File | File[] } {
  if (owner.kind === 'not-ready') {
    return { kind: 'notice', notice: owner.notice ?? nativeChatWorktreeNotReadyNotice() }
  }
  if (Array.isArray(images)) {
    if (owner.kind !== 'remote' || owner.staging) {
      return { kind: 'files', files: images }
    }
    // Web terminals can save pictures on their host without staging client files.
    if (!owner.clipboardImageEnvironmentId) {
      return { kind: 'notice', notice: nativeChatLocalAttachmentUnsupportedNotice() }
    }
  }
  return { kind: 'clipboard', images }
}

/** The event's prompt text, with any rich-text links kept as Markdown. */
export function clipboardEventPastedText(
  event: ClipboardEventLike,
  attachingFile: boolean
): string {
  return withPastedLinks(
    clipboardEventPromptText(event, attachingFile),
    event.clipboardData?.getData('text/html')
  )
}

/** Separate copied-file labels from prompt text; reuse eventFilePaths when the event already resolved them. */
type ClipboardPasteRead = {
  text: string
  copiedFilePaths: string[]
  /** Null when the read skipped the image check. */
  hasImage: boolean | null
  imageProbeError?: string
}

/** Image presence after a menu paste: the read's own check when it ran, else one more check. */
export async function clipboardPasteHasImage(
  read: ClipboardPasteRead | null,
  onError: (error: unknown) => void
): Promise<boolean> {
  if (read?.imageProbeError) {
    onError(new Error(read.imageProbeError))
    return false
  }
  if (read && read.hasImage !== null) {
    return read.hasImage
  }
  // A failed read (e.g. text too large) or a skipped check (web, or files beside prompt text) can still carry a picture.
  return window.api.ui.clipboardHasImage().then(
    (hasImage) => hasImage === true,
    (error) => {
      // A failed read already showed its own notice.
      if (read) {
        onError(error)
      }
      return false
    }
  )
}

export async function readClipboardPasteText(
  maxBytes: number,
  {
    eventFilePaths,
    imageProbe = 'without-text'
  }: { eventFilePaths?: string[]; imageProbe?: ClipboardPasteImageProbe } = {}
): Promise<ClipboardPasteRead> {
  const read = await window.api.ui.readClipboardPasteContent({
    maxBytes,
    linkHtml: true,
    imageProbe,
    skipFilePaths: eventFilePaths !== undefined
  })
  const { text, hasImage, imageProbeError } = read
  const filePaths = eventFilePaths ?? read.filePaths
  if (!copiesOnlyFiles(text, filePaths)) {
    return {
      text: withPastedLinks(text, read.linkHtml),
      copiedFilePaths: [],
      hasImage,
      imageProbeError
    }
  }
  // macOS lists a screenshot tool's saved file beside its picture; only Finder also names files.
  const picture = text === '' && isMacPlatform() && hasImage === true
  return { text, copiedFilePaths: picture ? [] : filePaths, hasImage, imageProbeError }
}
