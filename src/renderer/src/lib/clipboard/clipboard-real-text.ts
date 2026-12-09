import {
  clipboardEventPromptText,
  type ClipboardDataLike,
  type ClipboardEventDataLike,
  type ClipboardFileLike
} from '../../../../shared/native-chat/input/composer/native-chat-clipboard-event'
import { escapeRegex } from '../../../../shared/text/regex-escaping'

/** How a srcset can write the URL: as is, or relative to the absolute src Copy Image writes. */
function srcsetSpellings(label: string, src: string | undefined): string[] {
  const url = URL.parse(label)
  const dir = src === undefined ? null : URL.parse('.', src)
  if (!url || !dir || url.origin === 'null' || url.origin !== dir.origin) {
    return [label]
  }
  const path = url.href.slice(url.origin.length)
  const spellings = [label, `//${url.host}${path}`, path]
  return url.href.startsWith(dir.href) && url.href !== dir.href
    ? [...spellings, url.href.slice(dir.href.length)]
    : spellings
}

/** A browser's Copy Image labels its one image with the URL it loaded: the <img> src, or a srcset candidate. */
function textOnlyLabelsCopiedImage<F extends ClipboardFileLike>(
  text: string,
  data: ClipboardDataLike<F>
): boolean {
  const url = text.trim()
  if (
    data.files.length !== 1 ||
    /\s/.test(url) ||
    Array.from(data.items).filter((item) => item.type.startsWith('image/')).length !== 1
  ) {
    return false
  }
  // Spreadsheet cells holding a URL also carry a picture, but their HTML is a table. Only the
  // <img> tag is parsed (to decode its attributes), so a large HTML payload costs one linear scan.
  const imageTags = data.getData('text/html').match(/<img\b[^<>]*>/gi)
  if (imageTags?.length !== 1) {
    return false
  }
  const image = new DOMParser().parseFromString(imageTags[0], 'text/html').querySelector('img')
  const src = image?.getAttribute('src') ?? undefined
  const srcset = image?.getAttribute('srcset')
  if (src === url) {
    return true
  }
  if (!srcset) {
    return false
  }
  // Copy Image makes src absolute but leaves srcset as authored; a srcset URL ends at whitespace or a comma.
  const candidates = srcsetSpellings(url, src).map(escapeRegex).join('|')
  return new RegExp(`(?:^|[\\s,])(?:${candidates})(?=[\\s,]|$)`).test(srcset)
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
