import { clipboardFormatsIncludeImage } from '../../../../../shared/clipboard/clipboard-image'
import { getBrowserPlatform } from '../web-storage'
import {
  assertClipboardTextWithinLimitWithYield,
  type ReadClipboardTextOptions
} from '../../../../../shared/clipboard/clipboard-text'
import {
  shouldProbeClipboardPasteImage,
  type ClipboardPasteContent,
  type ReadClipboardPasteContentOptions
} from '../../../../../shared/clipboard/clipboard-paste-content'

export async function readWebClipboardText(options?: ReadClipboardTextOptions): Promise<string> {
  return assertClipboardTextWithinLimitWithYield(
    await (navigator.clipboard?.readText?.() ?? ''),
    options
  )
}

/** Browsers expose copied files and HTML only inside a paste event; a programmatic HTML read would prompt. */
export async function readWebClipboardPasteContent(
  options?: ReadClipboardPasteContentOptions
): Promise<ClipboardPasteContent> {
  const text = await readWebClipboardText(options)
  const filePaths: string[] = []
  // Each browser clipboard read can prompt, so probe only when the caller needs the answer.
  const probeImage = shouldProbeClipboardPasteImage(
    options?.imageProbe,
    text,
    filePaths,
    getBrowserPlatform()
  )
  const probePlainText = text === '' && options?.probePlainText === true
  if (!probeImage && !probePlainText) {
    return { text, filePaths, linkHtml: '', hasImage: null }
  }
  try {
    const items = (await navigator.clipboard?.read?.()) ?? []
    return {
      text,
      ...(probePlainText && {
        hasPlainText: items.some((item) => item.types.includes('text/plain'))
      }),
      filePaths,
      linkHtml: '',
      hasImage: probeImage ? items.some((item) => clipboardFormatsIncludeImage(item.types)) : null
    }
  } catch (error) {
    const imageProbeError = error instanceof Error ? error.message : String(error)
    return { text, filePaths, linkHtml: '', hasImage: probeImage ? false : null, imageProbeError }
  }
}
