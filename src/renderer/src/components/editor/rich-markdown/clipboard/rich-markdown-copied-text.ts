// Why: other apps get Markdown source as plain text, but these editors insert plain text literally.
let lastCopy: { source: string; visibleText: string } | null = null

export function rememberRichMarkdownCopy(source: string, visibleText: string): void {
  if (source && source !== visibleText) {
    lastCopy = { source, visibleText }
  }
}

/** Visible text when the clipboard still holds the last copied source; other text is unchanged. */
export function getRichMarkdownPastedText(text: string): string {
  // Windows clipboards return CRLF; the length check keeps unrelated large pastes cheap.
  return lastCopy &&
    text.length < lastCopy.source.length * 2 &&
    text.replaceAll('\r\n', '\n') === lastCopy.source
    ? lastCopy.visibleText
    : text
}
