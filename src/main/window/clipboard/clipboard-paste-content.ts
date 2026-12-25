import { clipboard } from 'electron'
import { clipboardFormatSnapshot } from './clipboard-formats'
import { noteClipboardRead } from './clipboard-slow-source'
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
  const textReadAt = performance.now()
  const plainText = await readClipboardPlainText({
    ...reader,
    readText: () => clipboard.readText()
  })
  noteClipboardRead(textReadAt)
  const text = await assertClipboardTextWithinLimitWithYield(plainText, options)
  if (textOnly) {
    return { text, filePaths: [], linkHtml: '', hasImage: null }
  }
  const filesReadAt = performance.now()
  const filePaths = options.skipFilePaths ? [] : await readClipboardCopiedFilePaths(reader)
  noteClipboardRead(filesReadAt)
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
