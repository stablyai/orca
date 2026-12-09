import {
  clipboardEventPromptText,
  type ClipboardDataLike,
  type ClipboardEventDataLike,
  type ClipboardFileLike
} from '../../../../shared/native-chat/input/composer/native-chat-clipboard-event'

// Copy Image HTML is an <img> plus a few wrapper tags (meta, html, body, fragment comments).
const MAX_COPIED_IMAGE_HTML_TAGS = 16
const HTML_MARKUP = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi

/** True when the HTML is exactly one <img> and wrapper markup with no text. Bounded by tag count, no DOM parse. */
function htmlIsOneImage(html: string): boolean {
  let tags = 0
  for (let index = html.indexOf('<'); index !== -1; index = html.indexOf('<', index + 1)) {
    if (++tags > MAX_COPIED_IMAGE_HTML_TAGS) {
      return false
    }
  }
  let images = 0
  const text = html.replace(HTML_MARKUP, (_markup: string, closing?: string, name?: string) => {
    if (!closing && name?.toLowerCase() === 'img') {
      images++
    }
    return ''
  })
  return images === 1 && text.trim() === ''
}

/** A browser's Copy Image labels its one image with the URL it loaded and puts only that <img> in text/html. */
function textOnlyLabelsCopiedImage<F extends ClipboardFileLike>(
  text: string,
  data: ClipboardDataLike<F>
): boolean {
  return (
    data.files.length === 1 &&
    !/\s/.test(text.trim()) &&
    Array.from(data.items).filter((item) => item.type.startsWith('image/')).length === 1 &&
    // Spreadsheet cells holding a URL also carry a picture, but their HTML is a table with text.
    htmlIsOneImage(data.getData('text/html'))
  )
}

/** Real text, not just copied-file labels: Office copies carry a picture of their text, Finder copies only name files. */
export function clipboardEventHasRealText<F extends ClipboardFileLike>(
  event: ClipboardEventDataLike<F>
): boolean {
  const text = clipboardEventPromptText(event, true)
  return (
    text !== '' && !(event.clipboardData && textOnlyLabelsCopiedImage(text, event.clipboardData))
  )
}
