import { clipboard } from 'electron'
import { readCopiedChatMessageText } from './clipboard-chat-message'
import { clipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardPlainText } from './clipboard-plain-text-read'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'
import { readClipboardImageSource } from './clipboard-image-source'
import { clipboardHtmlMayHaveLinks } from '../../../shared/clipboard/clipboard-link-html'
import { assertClipboardTextWithinLimitWithYield } from '../../../shared/clipboard/clipboard-text'
import {
  shouldProbeClipboardPasteImage,
  type ClipboardPasteContent,
  type ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'
import { errorMessage } from '../../../shared/errors/error-message'

/** One clipboard.read() per paste: on macOS each read waits on the pasteboard, and a stalled source app holds main for each one. */
export async function readClipboardPasteContent(
  options: ReadClipboardPasteContentOptions = {},
  /** Text-only senders (dashboard popouts) never get file, HTML or image access. */
  textOnly = false
): Promise<ClipboardPasteContent> {
  const reader = clipboardFormatSnapshot()
  const filePaths =
    textOnly || options.skipFilePaths ? [] : await readClipboardCopiedFilePaths(reader)
  const chatText =
    !textOnly && options.chatMessage
      ? await readCopiedChatMessageText(reader, filePaths)
      : undefined
  const text = await assertClipboardTextWithinLimitWithYield(
    chatText ?? (await readClipboardPlainText({ ...reader, readText: () => clipboard.readText() })),
    options
  )
  if (textOnly) {
    return { text, filePaths: [], linkHtml: '', hasImage: null }
  }
  if (chatText !== undefined) {
    return { text, filePaths, chatMessage: true, linkHtml: '', hasImage: null }
  }
  const linkHtml = options.linkHtml
    ? await reader
        .readHtml()
        .then((html) => (clipboardHtmlMayHaveLinks(html) ? html : ''))
        .catch(() => '')
    : ''
  if (!shouldProbeClipboardPasteImage(options.imageProbe, text, filePaths, process.platform)) {
    return { text, filePaths, linkHtml, hasImage: null }
  }
  try {
    const hasImage = (await readClipboardImageSource(reader)) !== null
    return { text, filePaths, linkHtml, hasImage }
  } catch (error) {
    const imageProbeError = errorMessage(error)
    return { text, filePaths, linkHtml, hasImage: false, imageProbeError }
  }
}
