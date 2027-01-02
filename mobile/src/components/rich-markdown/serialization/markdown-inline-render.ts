import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '#shared/markdown/markdown-code-span-runs'
import {
  decodeMarkdownEntities,
  entityStartBefore,
  escapeAttr,
  escapeHtml,
  escapeLiteralHtml
} from './markdown-escaping'
import { routeMarkdownHref } from '../../markdown/links/markdown-href-routing'
import { flanking, isSpaceAt } from './markdown-emphasis-boundaries'
import {
  bareUrlLinkEnd,
  createParenCloseLookup,
  scanUrl,
  scanImg,
  scanLink,
  type SearchCursor
} from './markdown-inline-scanners'
import { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-emphasis-emit'
import { spelledAngleHtml } from './markdown-spelled-angles'
import { getDelimStream, type InlineDelimiterStream } from './markdown-inline-delimiters'
import { rawHtmlEnd, type RawHtmlCursor } from './markdown-raw-html'

/** Holds a workspace image's markdown path; the page resolves it, so the host loads `src` instead. */
export const WORKSPACE_IMAGE_PATH_ATTRIBUTE = 'data-workspace-path'

// The reader gives &copy; and &amp;copy; the same attribute value. Keep their spellings distinct on save.
export const RAW_LINK_TARGET_ATTRIBUTE = 'data-raw-link-target'
export const RAW_LINK_TITLE_ATTRIBUTE = 'data-raw-link-title'

/** Holds the URL a bare-URL link was rendered from. */
export const BARE_URL_LINK_ATTRIBUTE = 'data-bare-url'

/** Holds the punctuation the source had right after a bare URL, which the reader took as that URL's end rather than as markup. */
export const BARE_URL_TAIL_ATTRIBUTE = 'data-bare-url-tail'

/** Marks a list item's line break that came from the source, with the wrapped lines' indent measured from the marker's content column. */
export const WRAP_INDENT_ATTRIBUTE = 'data-wrap-indent'

/** Marks a list item's `<br>` tag written in the source, which is never the browser's caret placeholder. */
export const SOURCE_BREAK_ATTRIBUTE = 'data-source-break'

/** Marks a list item whose source held a fence or a block after a blank line, so it saves block by block rather than as one line. */
export const ITEM_BLOCKS_ATTRIBUTE = 'data-item-blocks'

/** Marks a nested item, or an item's code block or the paragraph after one, below a blank line. */
export const BLANK_BEFORE_ATTRIBUTE = 'data-blank-before'
export const BARE_MARKER_ATTRIBUTE = 'data-bare-marker'

/** Ties the lists the reader split from one source list by item kind, so they save as that one list. */
export const LIST_RUN_ATTRIBUTE = 'data-list-run'

export { UNDERSCORE_DELIMITER_ATTRIBUTE }

function rawLinkAttribute(
  value: string,
  escaped: string,
  attribute = RAW_LINK_TARGET_ATTRIBUTE
): string {
  return /&amp;[a-z][a-z0-9]*;/i.test(escaped) && !/[\r\n]/.test(value)
    ? ` ${attribute}="${escapeLiteralHtml(value)}"`
    : ''
}

function imageSourceAttribute(href: string): string {
  const name =
    routeMarkdownHref(decodeMarkdownEntities(href)).kind === 'file'
      ? WORKSPACE_IMAGE_PATH_ATTRIBUTE
      : 'src'
  const address = escapeAttr(href)
  return `${name}="${address}"${rawLinkAttribute(href, address)}`
}

function opensAngleBefore(text: string, index: number): boolean {
  if (text.charCodeAt(index - 1) === 60 /* < */) {
    return true
  }
  const reference = entityStartBefore(text, index)
  return reference !== -1 && decodeMarkdownEntities(text.slice(reference, index)) === '<'
}

/** A bare URL's link and the punctuation left after it, as the page holds them. */
export function bareUrlHtml(url: string, tail: string, source?: string): string {
  const link = escapeLiteralHtml(url)
  const href = link.replace(/\r\n?|\n/g, ' ')
  const text = escapeLiteralHtml(tail)
  const tailAttribute = text ? ` ${BARE_URL_TAIL_ATTRIBUTE}="${text}"` : ''
  const raw = source ? rawLinkAttribute(source, link + text) : ''
  return `<a href="${href}" ${BARE_URL_LINK_ATTRIBUTE}="${href}"${tailAttribute}${raw}>${link}</a>${text}`
}

// Preserve an existing path's spelling unless the reader would take adjacent text into it.
export const OPEN_PATH_ATTRIBUTE = 'data-open-path'

function linkTarget(target: string): [string, string] {
  const titled = target.match(/^(\S+)\s+"([^"]*)"$/)
  if (!titled) {
    return [target, '']
  }
  const title = titled[2]!
  const escaped = escapeAttr(title)
  return [
    titled[1]!,
    ` title="${escaped}"${rawLinkAttribute(title, escaped, RAW_LINK_TITLE_ATTRIBUTE)}`
  ]
}

function formatCodeSpan(rawCode: string): string {
  let code = rawCode.replace(/\r\n?|\n/g, ' ')
  if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
    code = code.slice(1, -1)
  }
  return `<code>${escapeLiteralHtml(code)}</code>`
}

/** The image at `start`, whose alt text ends at `altEnd` and whose target ends at `end`. */
function imageHtml(text: string, start: number, altEnd: number, end: number): string {
  const [src, title] = linkTarget(text.slice(altEnd + 2, end))
  return `<img ${imageSourceAttribute(src)}${title} alt="${escapeAttr(text.slice(start + 2, altEnd))}" />`
}

/** A link's opening tag, for what its parentheses hold. */
function linkOpenTag(target: string): string {
  const [href, title] = linkTarget(target)
  const address = escapeAttr(href)
  const original =
    href.includes('(') && !href.includes(')') ? ` ${OPEN_PATH_ATTRIBUTE}="${address}"` : ''
  return `<a href="${address}"${title}${original}${rawLinkAttribute(href, address)}>`
}

/** The link for the bare URL between `start` and `end`. */
function bareUrlLinkHtml(text: string, start: number, end: number): string {
  const rawUrl = text.slice(start, end)
  // Split as shown, so a character reference is never cut in half.
  const url = decodeMarkdownEntities(rawUrl)
  // `<url>` gives the address exactly, however its `<` is spelled.
  const exact = text.charCodeAt(end) === 62 && opensAngleBefore(text, start)
  const linkEnd = exact ? url.length : bareUrlLinkEnd(url)
  // The tail stays literal text, never delimiters: the rest of the line reads as it did with the tail in the link.
  const source = rawUrl === url ? undefined : rawUrl
  return bareUrlHtml(url.slice(0, linkEnd), url.slice(linkEnd), source)
}

const CLEAR_REGEXP_INPUT = /^/
const LARGE_INPUT_THRESHOLD = 4096

// Single-pass O(n) inline tokenizer with online CommonMark emphasis resolution and linear-bounded image/link/URL scans.
export function renderInline(text: string, allowLineBreaks = false, insideLink = false): string {
  const pattern =
    /\\[\\*_[](?:\\[\\*_[])*|`+|https?:\/\/|<[bB][rR][ \t]*\/?>|<(?:[A-Za-z]|!--)|\*+|_+|~~+|!\[|\[/g
  const firstMatch = pattern.exec(text)
  if (firstMatch === null) {
    if (text.length > LARGE_INPUT_THRESHOLD) {
      CLEAR_REGEXP_INPUT.test('')
    }
    return spelledAngleHtml(text)
  }

  let codeSpans: MarkdownCodeSpanScanner | undefined
  let failedCodeSpans: Set<number> | null = null
  let stream: InlineDelimiterStream | null = null
  const bracketCursor: SearchCursor = [-2, text.length]
  const rawHtmlCursor: RawHtmlCursor = [-1, -1]
  const closeParenFor = createParenCloseLookup(text)
  let output = ''
  let underscoreId = 0
  let lastWasBreak = false
  let lastIndex = 0
  let rawHtmlUntil = 0

  const getCodeSpans = () => (codeSpans ??= createRawMarkdownCodeSpanScanner(text))
  const appendChunk = (chunk: string) => {
    if (!chunk) {
      return
    }
    output += stream?.buf() ? stream.part(chunk) : chunk
  }
  const flushPlainUpTo = (index: number) => {
    if (index <= lastIndex) {
      return
    }
    appendChunk(spelledAngleHtml(text.slice(lastIndex, index)))
    lastWasBreak = false
  }

  const emitBracket = (start: number, res: [number, number, boolean], build: () => string) => {
    flushPlainUpTo(start)
    const nextPos = res[1] + 1
    appendChunk(res[2] ? build() : spelledAngleHtml(text.slice(start, nextPos)))
    lastWasBreak = false
    pattern.lastIndex = lastIndex = nextPos
  }
  for (let match: RegExpExecArray | null = firstMatch; match; match = pattern.exec(text)) {
    const token = match[0]
    const start = match.index
    const end = pattern.lastIndex
    const code0 = token.charCodeAt(0)

    // Inside raw HTML only a `<br>` (the writer spells a literal one `&lt;br>`) and a bare URL (stays tappable) still read.
    if (start < rawHtmlUntil && code0 !== 104 /* h: https?:// */ && !token.endsWith('>')) {
      continue
    }
    if (code0 === 92 /* \ */) {
      flushPlainUpTo(start)
      appendChunk(token)
      lastWasBreak = false
      lastIndex = end
    } else if (token.endsWith('>') /* <br> */) {
      if (!allowLineBreaks) {
        continue
      }
      flushPlainUpTo(start)
      appendChunk('<br />')
      lastWasBreak = true
      lastIndex = end
    } else if (code0 === 60 /* < */) {
      // A raw HTML tag or comment is text as written: no `_` or link inside it is markup.
      const htmlEnd = rawHtmlEnd(text, start, rawHtmlCursor)
      if (htmlEnd === -1) {
        // Rescan from the letter: `<https://...>` still opens a URL.
        pattern.lastIndex = start + 1
        continue
      }
      rawHtmlUntil = htmlEnd
    } else if (code0 === 96 /* ` */) {
      const spanEnd = getCodeSpans().findSpanEnd(start)
      if (spanEnd === null) {
        continue
      }
      flushPlainUpTo(start)
      appendChunk(formatCodeSpan(text.slice(end, spanEnd - token.length)))
      lastWasBreak = false
      pattern.lastIndex = lastIndex = spanEnd
    } else if (code0 === 33 /* ! */) {
      const img = scanImg(text, start, bracketCursor, closeParenFor)
      if (!img) {
        continue
      }
      emitBracket(start, img, () => imageHtml(text, start, img[0], img[1]))
    } else if (code0 === 91 /* [ */) {
      if (insideLink) {
        continue
      }
      const [link, crossed] = scanLink(text, start, getCodeSpans, closeParenFor, failedCodeSpans)
      if (!link) {
        if (crossed) {
          failedCodeSpans ??= new Set()
          for (const s of crossed) {
            failedCodeSpans.add(s)
          }
        }
        continue
      }
      emitBracket(start, link, () => {
        const label = text.slice(start + 1, link[0])
        return `${linkOpenTag(text.slice(link[0] + 2, link[1]))}${renderInline(label, allowLineBreaks, true)}</a>`
      })
    } else if (code0 === 104 /* h: https?:// */) {
      flushPlainUpTo(start)
      const urlEnd = scanUrl(
        text,
        end,
        stream?.open() ? (ch, s, e) => stream!.url(ch, s, e, underscoreId) : null
      )
      appendChunk(
        !insideLink && urlEnd > end
          ? bareUrlLinkHtml(text, start, urlEnd)
          : escapeHtml(text.slice(start, urlEnd))
      )
      lastWasBreak = false
      pattern.lastIndex = lastIndex = urlEnd
    } else {
      const ch: '*' | '_' | '~' = code0 === 42 ? '*' : code0 === 95 ? '_' : '~'
      if (ch === '~' && token.length !== 2 && token.length !== 4) {
        continue
      }
      const effectiveBreakBefore = start === lastIndex && lastWasBreak
      const flank = flanking(text, start, end, ch, allowLineBreaks, effectiveBreakBefore)
      if (flank === 0) {
        if (ch === '_') {
          underscoreId++
        }
        continue
      }
      flushPlainUpTo(start)
      // Fast path for flat `*x*`/`**x**`/`_x_`/`__x__` when no stream is active (avoids per-label stream setup on 133k links).
      if (!stream?.buf() && (ch === '*' || ch === '_') && flank === 1 && token.length <= 2) {
        const next = pattern.exec(text)
        const inner = next?.[0] === token ? text.slice(end, next.index) : null
        if (
          inner !== null &&
          flanking(text, next!.index, pattern.lastIndex, ch, allowLineBreaks, false) === 2 &&
          (ch === '*' ||
            (isSpaceAt(text, start, true, effectiveBreakBefore) &&
              isSpaceAt(text, pattern.lastIndex, false, false)))
        ) {
          const tag = token.length === 2 ? 'strong' : 'em'
          output += `<${tag}>${spelledAngleHtml(inner)}</${tag}>`
          lastWasBreak = false
          lastIndex = pattern.lastIndex
          continue
        }
        pattern.lastIndex = end
      }
      stream ??= getDelimStream(text, allowLineBreaks)
      const flushed = stream.delim(
        ch,
        start,
        end,
        (flank & 1) !== 0,
        (flank & 2) !== 0,
        underscoreId
      )
      if (flushed) {
        output += flushed
      }
      lastWasBreak = false
      lastIndex = end
    }
  }

  flushPlainUpTo(text.length)
  if (stream?.buf()) {
    output += stream.flush()
  }
  if (text.length > LARGE_INPUT_THRESHOLD) {
    CLEAR_REGEXP_INPUT.test('')
  }
  return output
}
