import { markdownPlainText } from '../../../../../src/shared/markdown/markdown-plain-text'

// A one-line preview never shows more than this, so a long reply costs no more than a short one.
export const PREVIEW_SOURCE_CHARS = 1000

/** A list row's grey line from text that may be Markdown: "**Fixed** the `auth` bug" reads "Fixed the auth bug". */
export function markdownPreviewLine(text: string): string {
  return markdownPlainText(text.slice(0, PREVIEW_SOURCE_CHARS))
}
