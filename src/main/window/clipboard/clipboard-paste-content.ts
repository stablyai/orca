import { clipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardPlainText } from './clipboard-plain-text-read'
import { readClipboardCopiedFilePaths } from './clipboard-copied-file-paths'
import { readClipboardImageSource } from './clipboard-image-source'
import { clipboardHtmlMayHaveLinks } from '../../../shared/clipboard/clipboard-link-html'
import {
  assertClipboardTextWithinLimitWithYield,
  CLIPBOARD_READ_INTERRUPTED_ERROR,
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
  const plain = await readClipboardPlainText(reader).catch((error) => {
    // If the initial read failed, native fallback could block on the same owner or paste a newer copy.
    if (clipboardChangeCount !== undefined) {
      throw new Error(CLIPBOARD_READ_INTERRUPTED_ERROR, { cause: error })
    }
    throw error
  })
  const text = await assertClipboardTextWithinLimitWithYield(plain, options)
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
