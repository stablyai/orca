import {
  isAgentConvertibleImagePath,
  isAgentInlineImagePath
} from '../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { CHAT_CLIPBOARD_HTML_ATTRIBUTE } from '#shared/clipboard/clipboard-paste-content'
import { isChatAttachmentStorePath } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  clipboardEventPromptText,
  textOnlyLabelsCopiedFiles
} from '../../../../../shared/native-chat/input/composer/native-chat-clipboard-event'
import { withPastedLinks } from './native-chat-pasted-links'
import type { ClipboardPasteImageProbe } from '../../../../../shared/clipboard/clipboard-paste-content'

/** Copied files whose text, if any, only names them: they attach as files, not prompt text. */
function copiesOnlyFiles(text: string, filePaths: readonly string[]): boolean {
  if (!filePaths.length || !text || textOnlyLabelsCopiedFiles(text, filePaths)) {
    return filePaths.length > 0
  }
  if (!isMacPlatform()) {
    return false
  }
  // Finder can compose accents and hide image extensions. Only trust labels beside native paths.
  const labels = text.trim().split(/\r\n?|\n/, filePaths.length + 1)
  if (labels.length !== filePaths.length) {
    return false
  }
  const remaining = new Map<string, number>()
  for (const label of labels) {
    const key = label.normalize('NFC')
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  const names = filePaths.map((path) => path.slice(path.lastIndexOf('/') + 1).normalize('NFC'))
  // A longer filename can use a shorter one's full name as its label.
  return names
    .sort((a, b) => b.length - a.length)
    .every((name) => {
      const image = isAgentInlineImagePath(name) || isAgentConvertibleImagePath(name)
      const key = !remaining.get(name) && image ? name.slice(0, name.lastIndexOf('.')) : name
      const count = remaining.get(key)
      if (!count) {
        return false
      }
      remaining.set(key, count - 1)
      return true
    })
}

/** Accept native pane clipboard events and React synthetic events. */
export type ClipboardEventLike = {
  clipboardData: DataTransfer | null
  preventDefault: () => void
  defaultPrevented: boolean
  isTrusted?: boolean
}

/** Use drop-style resolution only when every copied file has a local path and text contains labels alone. */
function clipboardEventFilePaths(event: ClipboardEventLike): string[] {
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
  return paths
}

export function clipboardEventCopiedFilePaths(
  event: ClipboardEventLike,
  paths = clipboardEventFilePaths(event)
): string[] {
  return copiesOnlyFiles(event.clipboardData?.getData('text/plain') ?? '', paths) ? paths : []
}

/** Chromium may expose just the files of a mixed native item. Read Orca's caption from that same copy. */
export function chatClipboardEventFiles(event: ClipboardEventLike) {
  const paths = clipboardEventFilePaths(event)
  const readNative =
    event.isTrusted === true &&
    ((paths.length > 0 && paths.every(isChatAttachmentStorePath)) ||
      event.clipboardData?.getData('text/html').includes(CHAT_CLIPBOARD_HTML_ATTRIBUTE) === true)
  return { paths: clipboardEventCopiedFilePaths(event, paths), readNative }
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
  chatMessage?: boolean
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
    chatMessage: eventFilePaths === undefined,
    imageProbe,
    skipFilePaths: eventFilePaths !== undefined
  })
  if (read.chatMessage) {
    return {
      text: read.text,
      copiedFilePaths: read.filePaths,
      hasImage: false,
      chatMessage: true
    }
  }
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
