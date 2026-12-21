import { clipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardPlainText } from './clipboard-plain-text-read'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'
import { readClipboardImageSource } from './clipboard-image-source'
import { clipboardHtmlMayHaveLinks } from '../../../shared/clipboard/clipboard-link-html'
import {
  CLIPBOARD_READ_INTERRUPTED_ERROR,
  CLIPBOARD_TEXT_TOO_LARGE_ERROR,
  getClipboardTextReadMaxBytes,
  isClipboardTextByteLengthOverLimitWithYield,
  throwIfClipboardReadInterrupted
} from '../../../shared/clipboard/clipboard-text'
import {
  shouldProbeClipboardPasteImage,
  type ClipboardPasteContent,
  type ReadClipboardPasteContentOptions
} from '../../../shared/clipboard/clipboard-paste-content'

/** Share the format snapshot across file, HTML and image probes. */
export async function readClipboardPasteContent(
  options: ReadClipboardPasteContentOptions = {},
  /** Text-only senders (dashboard popouts) never get file, HTML or image access. */
  textOnly = false
): Promise<ClipboardPasteContent> {
  const reader = clipboardFormatSnapshot()
  const { clipboardChangeCount } = reader
  // Text controls can retry natively, which would ask the same unresponsive owner again.
  const allowAlternateFormats =
    clipboardChangeCount !== undefined && !textOnly && options.imageProbe !== undefined
  const plain = await readClipboardPlainText(reader, allowAlternateFormats).catch((error) => {
    if (clipboardChangeCount !== undefined) {
      throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR, { cause: error })
    }
    throw error
  })
  const text = plain ?? ''
  if (
    await isClipboardTextByteLengthOverLimitWithYield(text, getClipboardTextReadMaxBytes(options))
  ) {
    if (!allowAlternateFormats || options.imageProbe !== 'always') {
      throw new Error(CLIPBOARD_TEXT_TOO_LARGE_ERROR)
    }
    // Keep the original count for Native Chat's image fallback.
    return {
      text: '',
      textTooLarge: true,
      filePaths: [],
      linkHtml: '',
      hasImage: null,
      clipboardChangeCount
    }
  }
  if (textOnly) {
    return { text, filePaths: [], linkHtml: '', hasImage: null }
  }
  const filePaths = options.skipFilePaths ? [] : await readClipboardCopiedFilePaths(reader)
  const linkHtml = options.linkHtml
    ? await reader
        .readHtml()
        .then((html) => (clipboardHtmlMayHaveLinks(html) ? html : ''))
        .catch((error) => {
          throwIfClipboardReadInterrupted(error)
          return ''
        })
    : ''
  if (plain === null && !linkHtml) {
    throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR)
  }
  const content = { text, filePaths, linkHtml, clipboardChangeCount }
  if (!shouldProbeClipboardPasteImage(options.imageProbe, text, filePaths, process.platform)) {
    return { ...content, hasImage: null }
  }
  try {
    const hasImage = (await readClipboardImageSource(reader)) !== null
    return { ...content, hasImage }
  } catch (error) {
    throwIfClipboardReadInterrupted(error)
    const imageProbeError = error instanceof Error ? error.message : String(error)
    return { ...content, hasImage: false, imageProbeError }
  }
}
