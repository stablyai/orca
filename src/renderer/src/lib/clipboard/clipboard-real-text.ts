import {
  clipboardEventPromptText,
  type ClipboardDataLike,
  type ClipboardEventDataLike,
  type ClipboardFileLike
} from '../../../../shared/native-chat/input/composer/native-chat-clipboard-event'

// Copy Image HTML is an <img> plus a few wrapper tags (meta, html, body, fragment comments) with few attributes.
const MAX_COPIED_IMAGE_HTML_TAGS = 16
const MAX_COPIED_IMAGE_TAG_QUOTED_VALUES = 32
const TAG_OPEN = /<(\/?)([a-z][a-z0-9-]{0,63})(?![a-z0-9-])/iy

type ForwardIndexOf = (char: string, from: number) => number

/** indexOf for starts that only move forward: a character's last hit is reused, so each scan covers the HTML once. */
function createForwardIndexOf(html: string): ForwardIndexOf {
  const hits = new Map<string, number>()
  return (char, from) => {
    const hit = hits.get(char)
    if (hit !== undefined && (hit === -1 || hit >= from)) {
      return hit
    }
    const next = html.indexOf(char, from)
    hits.set(char, next)
    return next
  }
}

function earliestIndex(a: number, b: number): number {
  return a === -1 ? b : b === -1 ? a : Math.min(a, b)
}

/** Index just past the tag's closing '>', or -1. Quoted attribute values may hold '<' and '>'. */
function tagEnd(html: string, indexFrom: ForwardIndexOf, from: number): number {
  let cursor = from
  for (let quotedValues = 0; quotedValues <= MAX_COPIED_IMAGE_TAG_QUOTED_VALUES; quotedValues++) {
    const close = indexFrom('>', cursor)
    if (close === -1) {
      return -1
    }
    const quote = earliestIndex(indexFrom('"', cursor), indexFrom("'", cursor))
    const boundary = earliestIndex(close, quote)
    const stray = indexFrom('<', cursor)
    if (stray !== -1 && stray < boundary) {
      return -1
    }
    if (boundary === close) {
      return close + 1
    }
    const quoteEnd = indexFrom(html[quote], quote + 1)
    if (quoteEnd === -1) {
      return -1
    }
    cursor = quoteEnd + 1
  }
  return -1
}

// Why a scanner: DOMParser is quadratic on nested markup (Chromium on M4: 15 ms at 16 KB, 42 s at 1 MB of
// nested <div>s) and 13 ms on a 5 MB data: Copy Image, while this pass stays under 1.2 ms on all of them.
/** True when the HTML is exactly one <img> and wrapper markup with no text. One forward pass, no DOM parse. */
function htmlIsOneImage(html: string): boolean {
  const indexFrom = createForwardIndexOf(html)
  let images = 0
  let cursor = 0
  for (let tags = 0; ; tags++) {
    const start = indexFrom('<', cursor)
    if (html.slice(cursor, start === -1 ? undefined : start).trim() !== '') {
      return false
    }
    if (start === -1) {
      return images === 1
    }
    if (tags === MAX_COPIED_IMAGE_HTML_TAGS) {
      return false
    }
    if (html.startsWith('<!--', start)) {
      // Fragment comments hold no '>', so the first one must close the comment.
      const close = indexFrom('>', start + 4)
      if (close === -1 || !html.startsWith('--', close - 2)) {
        return false
      }
      cursor = close + 1
      continue
    }
    TAG_OPEN.lastIndex = start
    const open = TAG_OPEN.exec(html)
    if (!open) {
      return false
    }
    if (!open[1] && open[2].toLowerCase() === 'img') {
      images++
    }
    cursor = tagEnd(html, indexFrom, TAG_OPEN.lastIndex)
    if (cursor === -1) {
      return false
    }
  }
}

/** A browser's Copy Image labels its one image with the URL it loaded and puts only that <img> in text/html. */
function textOnlyLabelsCopiedImage(
  text: string,
  data: ClipboardDataLike<ClipboardFileLike>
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
    text.trim() !== '' &&
    !(event.clipboardData && textOnlyLabelsCopiedImage(text, event.clipboardData))
  )
}
