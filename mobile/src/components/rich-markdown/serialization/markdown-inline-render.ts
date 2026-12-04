import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import {
  decodeMarkdownEntities,
  escapeAttr,
  escapeHtml,
  escapeLiteralHtml
} from './markdown-escaping'
import { routeMarkdownHref } from '../../markdown/links/markdown-href-routing'
import {
  classifyDelimiterFlanking,
  isSpaceAfter,
  isSpaceBefore
} from './markdown-emphasis-boundaries'
import {
  scanBareUrlEnd,
  scanImageEnd,
  scanLinkEnd,
  type SearchCursor
} from './markdown-inline-scanners'
import {
  acquireDelimiterStream,
  UNDERSCORE_DELIMITER_ATTRIBUTE,
  type InlineDelimiterStream
} from './markdown-inline-delimiters'

/** Holds a workspace image's markdown path; the page resolves it, so the host loads `src` instead. */
export const WORKSPACE_IMAGE_PATH_ATTRIBUTE = 'data-workspace-path'

/** Holds the URL a bare-URL link was rendered from. */
export const BARE_URL_LINK_ATTRIBUTE = 'data-bare-url'

export { UNDERSCORE_DELIMITER_ATTRIBUTE }

function imageSourceAttribute(href: string): string {
  const name =
    routeMarkdownHref(decodeMarkdownEntities(href)).kind === 'file'
      ? WORKSPACE_IMAGE_PATH_ATTRIBUTE
      : 'src'
  return `${name}="${escapeAttr(href)}"`
}

function linkTarget(target: string): [string, string] {
  const titled = target.match(/^(\S+)\s+"([^"]*)"$/)
  return titled ? [titled[1]!, ` title="${escapeAttr(titled[2]!)}"`] : [target, '']
}

function formatCodeSpan(rawCode: string): string {
  let code = rawCode.replace(/\r\n?|\n/g, ' ')
  if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
    code = code.slice(1, -1)
  }
  return `<code>${escapeLiteralHtml(code)}</code>`
}

const CLEAR_REGEXP_INPUT = /^/
const LARGE_INPUT_THRESHOLD = 4096

// Single-pass O(n) inline tokenizer with online CommonMark emphasis resolution and O(n)-total image/link/URL scans.
export function renderInline(text: string, allowLineBreaks = false, insideLink = false): string {
  const pattern = insideLink
    ? /\\[\\*_[](?:\\[\\*_[])*|`+|https?:\/\/|<[bB][rR][ \t]*\/?>|\*+|_+|~~+|!\[/g
    : /\\[\\*_[](?:\\[\\*_[])*|`+|https?:\/\/|<[bB][rR][ \t]*\/?>|\*+|_+|~~+|!\[|\[/g
  let match = pattern.exec(text)
  if (match === null) {
    if (text.length > LARGE_INPUT_THRESHOLD) {
      CLEAR_REGEXP_INPUT.test('')
    }
    return escapeHtml(text)
  }

  let codeSpans: MarkdownCodeSpanScanner | undefined
  let failedCodeSpans: Set<number> | null = null
  let stream: InlineDelimiterStream | null = null
  const bracketCursor: SearchCursor = { pos: -2 }
  const parenCursor: SearchCursor = { pos: -2 }
  let output = ''
  let lineId = 0
  let underscoreId = 0
  let lastWasBreak = false
  let lastIndex = 0

  const getCodeSpans = () => (codeSpans ??= createRawMarkdownCodeSpanScanner(text))
  const appendChunk = (chunk: string) => {
    if (!chunk) {
      return
    }
    if (stream?.hasBuffered) {
      const flushed = stream.pushPart(chunk)
      if (flushed) {
        output += flushed
      }
    } else {
      output += chunk
    }
  }
  const flushPlainUpTo = (index: number) => {
    if (index <= lastIndex) {
      return
    }
    const plain = text.slice(lastIndex, index)
    if (stream?.hasLiveOpeners && plain.includes('\n')) {
      lineId++
    }
    appendChunk(escapeHtml(plain))
    lastWasBreak = false
  }

  try {
    while (match !== null) {
      const token = match[0]
      const start = match.index
      const end = pattern.lastIndex
      const code0 = token.charCodeAt(0)

      if (code0 === 92 /* \ */) {
        flushPlainUpTo(start)
        appendChunk(token)
        lastWasBreak = false
        lastIndex = end
      } else if (code0 === 60 /* < */) {
        if (!allowLineBreaks) {
          match = pattern.exec(text)
          continue
        }
        flushPlainUpTo(start)
        appendChunk('<br />')
        lastWasBreak = true
        lastIndex = end
      } else if (code0 === 96 /* ` */) {
        const spanEnd = getCodeSpans().findSpanEnd(start)
        if (spanEnd === null) {
          match = pattern.exec(text)
          continue
        }
        flushPlainUpTo(start)
        const rawCode = text.slice(end, spanEnd - token.length)
        if (stream?.hasLiveOpeners && rawCode.includes('\n')) {
          lineId++
        }
        appendChunk(formatCodeSpan(rawCode))
        lastWasBreak = false
        pattern.lastIndex = spanEnd
        lastIndex = spanEnd
      } else if (code0 === 33 /* ! */) {
        const img = scanImageEnd(text, start, bracketCursor, parenCursor)
        if (!img) {
          match = pattern.exec(text)
          continue
        }
        flushPlainUpTo(start)
        const nextPos = img.closeParen + 1
        if (stream?.hasLiveOpeners && text.slice(start, nextPos).includes('\n')) {
          lineId++
        }
        if (img.safe) {
          const [src, title] = linkTarget(text.slice(img.labelEnd + 2, img.closeParen))
          const alt = escapeAttr(text.slice(start + 2, img.labelEnd))
          appendChunk(`<img ${imageSourceAttribute(src)}${title} alt="${alt}" />`)
        } else {
          appendChunk(escapeHtml(text.slice(start, nextPos)))
        }
        lastWasBreak = false
        pattern.lastIndex = nextPos
        lastIndex = nextPos
      } else if (code0 === 91 /* [ */) {
        const { link, crossedSpans } = scanLinkEnd(
          text,
          start,
          getCodeSpans,
          parenCursor,
          failedCodeSpans
        )
        if (!link) {
          if (crossedSpans) {
            failedCodeSpans ??= new Set()
            for (const s of crossedSpans) {
              failedCodeSpans.add(s)
            }
          }
          match = pattern.exec(text)
          continue
        }
        flushPlainUpTo(start)
        const nextPos = link.closeParen + 1
        if (stream?.hasLiveOpeners && text.slice(start, nextPos).includes('\n')) {
          lineId++
        }
        if (link.safe) {
          const rawTarget = text.slice(link.labelEnd + 2, link.closeParen)
          const [href, title] = linkTarget(rawTarget)
          const label = text.slice(start + 1, link.labelEnd)
          appendChunk(
            `<a href="${escapeAttr(href)}"${title}>${renderInline(label, allowLineBreaks, true)}</a>`
          )
        } else {
          appendChunk(escapeHtml(text.slice(start, nextPos)))
        }
        lastWasBreak = false
        pattern.lastIndex = nextPos
        lastIndex = nextPos
      } else if (code0 === 104 /* h: https?:// */) {
        flushPlainUpTo(start)
        const urlEnd = scanBareUrlEnd(
          text,
          end,
          stream?.hasLiveOpeners
            ? (ch, s, e) => stream!.canCloseBareUrl(ch, s, e, lineId, underscoreId)
            : null
        )
        const rawUrl = text.slice(start, urlEnd)
        if (!insideLink && urlEnd > end) {
          const href = escapeAttr(rawUrl)
          appendChunk(
            `<a href="${href}" ${BARE_URL_LINK_ATTRIBUTE}="${href}">${escapeHtml(rawUrl)}</a>`
          )
        } else {
          appendChunk(escapeHtml(rawUrl))
        }
        lastWasBreak = false
        pattern.lastIndex = urlEnd
        lastIndex = urlEnd
      } else {
        const ch = token[0] as '*' | '_' | '~'
        if (ch === '~' && token.length !== 2 && token.length !== 4) {
          match = pattern.exec(text)
          continue
        }
        const effectiveBreakBefore = start === lastIndex && lastWasBreak
        const { canOpen, canClose } = classifyDelimiterFlanking(
          text,
          start,
          end,
          ch,
          allowLineBreaks,
          effectiveBreakBefore
        )
        if (!canOpen && !canClose) {
          if (ch === '_') {
            underscoreId++
          }
          match = pattern.exec(text)
          continue
        }
        flushPlainUpTo(start)
        // Fast path for flat `*x*`/`**x**`/`_x_`/`__x__` when no stream is active (avoids per-label stream setup on 133k links).
        if (
          !stream?.hasBuffered &&
          (ch === '*' || ch === '_') &&
          canOpen &&
          !canClose &&
          token.length <= 2
        ) {
          const nextMatch = pattern.exec(text)
          if (nextMatch !== null && nextMatch[0] === token) {
            const inner = text.slice(end, nextMatch.index)
            if (token.length === 2 || !inner.includes('\n')) {
              const closeFlank = classifyDelimiterFlanking(
                text,
                nextMatch.index,
                pattern.lastIndex,
                ch,
                allowLineBreaks,
                false
              )
              const safeUnder =
                ch === '*' ||
                (isSpaceBefore(text, start, effectiveBreakBefore) &&
                  isSpaceAfter(text, pattern.lastIndex, false))
              if (closeFlank.canClose && !closeFlank.canOpen && safeUnder) {
                const tag = token.length === 2 ? 'strong' : 'em'
                output += `<${tag}>${escapeHtml(inner)}</${tag}>`
                lastWasBreak = false
                lastIndex = pattern.lastIndex
                match = pattern.exec(text)
                continue
              }
            }
          }
          pattern.lastIndex = end
        }
        stream ??= acquireDelimiterStream(text, allowLineBreaks)
        const flushed = stream.pushDelimiter(
          ch,
          start,
          end,
          canOpen,
          canClose,
          lineId,
          underscoreId
        )
        if (flushed) {
          output += flushed
        }
        lastWasBreak = false
        lastIndex = end
      }

      match = pattern.exec(text)
    }

    flushPlainUpTo(text.length)
    if (stream?.hasBuffered) {
      output += stream.flush()
    }
    return output
  } finally {
    stream?.release()
    if (text.length > LARGE_INPUT_THRESHOLD) {
      CLEAR_REGEXP_INPUT.test('')
    }
  }
}
