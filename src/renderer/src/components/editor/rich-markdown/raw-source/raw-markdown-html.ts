import { createDetailsMatcher, isEditableDetailsHtmlBlock } from '../details/details-markdown-html'
import {
  formatMarkdownDocLinkBody,
  parseMarkdownDocLink
} from '../../markdown/documents/markdown-doc-links'
import { normalizeMarkdownReferenceLinks } from '../../markdown/source-scanning/markdown-reference-link-normalization'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { isReservedRichMarkdownTransportBody } from '../document/rich-markdown-source-transport'
import { matchHtmlSuperscriptLinkSource } from '../citations/rich-markdown-html-superscript-link-source'
import {
  hasBacktick,
  hasClosingFenceSuffix,
  skipMarkdownLineBreak
} from '../../../../../../shared/markdown/markdown-fence-scanner'

const INLINE_HTML_PATTERN = /^<!--[\s\S]*?-->|^<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/

const LINK_DESTINATION_PATTERN = /<(?:[^<>\n\\]|\\.)*>(?=[ \t]*\)|[ \t]+["'(])/y

function isEscaped(content: string, index: number): boolean {
  let backslashCount = 0
  for (let i = index - 1; i >= 0 && content[i] === '\\'; i -= 1) {
    backslashCount += 1
  }
  return backslashCount % 2 === 1
}

function findLineEnd(content: string, start: number): number {
  const newlineIndex = content.indexOf('\n', start)
  return newlineIndex === -1 ? content.length : newlineIndex
}

// The line's content without a CRLF's trailing \r.
function findLineContentEnd(content: string, start: number): number {
  const lineEnd = findLineEnd(content, start)
  return content[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd
}

function isLineOnlyHtml(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('<')) {
    return false
  }

  if (trimmed.startsWith('<!--')) {
    return trimmed.includes('-->')
  }

  return /^<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>$/.test(trimmed)
}

function matchBlockHtml(content: string, start: number): string | null {
  // Keep a CRLF's CR outside the envelope so CRLF and LF sources parse to the same node.
  const lineEnd = findLineContentEnd(content, start)
  const line = content.slice(start, lineEnd)
  return isLineOnlyHtml(line) ? line : null
}

type RawMarkdownHtmlEncodeOptions = { htmlSuperscriptLinks?: boolean }

/** Offsets just past one transport envelope; text between envelopes is copied verbatim. */
type RawMarkdownHtmlEnvelopeEnd = { encoded: number; source: number }

export function encodeRawMarkdownHtmlForRichEditor(
  content: string,
  codec: RichMarkdownEditorCodec,
  options: RawMarkdownHtmlEncodeOptions = {}
): string {
  return encodeMarkdownSource(normalizeMarkdownReferenceLinks(content), codec, options)
}

/** Encode without reference inlining, recording where each envelope ends in both strings. */
export function encodeRawMarkdownHtmlWithEnvelopeEnds(
  content: string,
  codec: RichMarkdownEditorCodec,
  options: RawMarkdownHtmlEncodeOptions
): { encoded: string; envelopeEnds: RawMarkdownHtmlEnvelopeEnd[] } {
  const envelopeEnds: RawMarkdownHtmlEnvelopeEnd[] = []
  return { encoded: encodeMarkdownSource(content, codec, options, envelopeEnds), envelopeEnds }
}

function encodeMarkdownSource(
  source: string,
  codec: RichMarkdownEditorCodec,
  { htmlSuperscriptLinks = false }: RawMarkdownHtmlEncodeOptions,
  envelopeEnds?: RawMarkdownHtmlEnvelopeEnd[]
): string {
  const matchDetails = createDetailsMatcher(source)
  const lastCommentClose = source.lastIndexOf('-->')
  const { transport } = codec
  let index = 0
  let nextDocLinkClose = 0
  let activeFence: '`' | '~' | null = null
  let activeFenceLength = 0
  let result = ''
  const nonWhitespace = /\S/g
  const fencePrefix = /(?:(?:[*+-]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/y
  let fenceProbe = -1
  let fenceLineStart = -1
  let fenceMatch: RegExpExecArray | null = null
  // A blank line, list item line or fence line ends the paragraph an inline code span must close in.
  const paragraphBreak =
    /\n(?:[ \t\r]*(?:\n|$)|[ \t]*(?:[*+-]|\d{1,9}[.)])[ \t]|[ \t]*(?:~{3,}|`{3,}(?![^`\n]*`)))/g
  let paragraphEnd = -1
  let lineEnd = -1

  while (index < source.length) {
    const isLineStart = index === 0 || source[index - 1] === '\n'
    let isFenceLine = false
    if (isLineStart) {
      // Reuse the lookahead across blank lines; only the line holding the fence toggles state.
      if (index > fenceProbe) {
        nonWhitespace.lastIndex = index
        fenceProbe = nonWhitespace.exec(source)?.index ?? source.length
        fencePrefix.lastIndex = fenceProbe
        fenceMatch = fencePrefix.exec(source)
        fenceLineStart = fenceMatch ? source.lastIndexOf('\n', fenceProbe - 1) + 1 : -1
      }
      if (fenceMatch && fenceLineStart === index) {
        const fenceChar = fenceMatch[1][0] as '`' | '~'
        const fenceLength = fenceMatch[1].length
        const infoStart = fenceProbe + fenceMatch[0].length
        const lineContentEnd = findLineContentEnd(source, fenceProbe)
        if (activeFence === null) {
          // A backtick in a backtick fence's info string makes the line a paragraph.
          if (fenceChar === '~' || !hasBacktick(source, infoStart, lineContentEnd)) {
            activeFence = fenceChar
            activeFenceLength = fenceLength
            isFenceLine = true
          }
        } else if (
          // A list marker can start a fence line but never closes one.
          fenceMatch[0].length === fenceLength &&
          activeFence === fenceChar &&
          fenceLength >= activeFenceLength &&
          hasClosingFenceSuffix(source, infoStart, lineContentEnd)
        ) {
          activeFence = null
          activeFenceLength = 0
          isFenceLine = true
        }
      }
    }

    if (activeFence || isFenceLine) {
      // Copy fenced and fence lines whole so a closing fence's backticks cannot open a code span.
      const nextLineStart = skipMarkdownLineBreak(source, findLineEnd(source, index))
      result += source.slice(index, nextLineStart)
      index = nextLineStart
      continue
    }

    if (source[index] === '`') {
      let tickCount = 0
      while (source[index + tickCount] === '`') {
        tickCount += 1
      }

      if (index > lineEnd) {
        lineEnd = findLineEnd(source, index)
      }
      // CommonMark closes inline code only on an exact-length backtick run in the same paragraph.
      let searchFrom = index + tickCount
      let closingIndex = -1
      while (searchFrom < source.length) {
        const candidate = source.indexOf('`'.repeat(tickCount), searchFrom)
        if (candidate === -1) {
          break
        }
        if (candidate > lineEnd) {
          if (index > paragraphEnd) {
            paragraphBreak.lastIndex = index
            paragraphEnd = paragraphBreak.exec(source)?.index ?? source.length
          }
          if (candidate >= paragraphEnd) {
            break
          }
        }
        if (
          (candidate === 0 || source[candidate - 1] !== '`') &&
          source[candidate + tickCount] !== '`'
        ) {
          closingIndex = candidate
          break
        }
        searchFrom = candidate + tickCount
        while (source[searchFrom] === '`') {
          searchFrom += 1
        }
      }

      if (closingIndex !== -1) {
        const rawSpan = source.slice(index, closingIndex + tickCount)
        result += rawSpan
        index = closingIndex + tickCount
        continue
      }
      // An unmatched run is literal text; rescanning its tail would pair the wrong backticks.
      result += source.slice(index, index + tickCount)
      index += tickCount
      continue
    }

    if (isLineStart) {
      const detailsHtml = matchDetails(index)
      if (detailsHtml && isEditableDetailsHtmlBlock(detailsHtml)) {
        // Editable details/summary nodes must bypass raw passthrough or reopen as inert HTML.
        result += detailsHtml.raw
        index += detailsHtml.raw.length
        continue
      }

      if (detailsHtml) {
        result += transport.create('block-html', detailsHtml.raw)
        index += detailsHtml.raw.length
        envelopeEnds?.push({ encoded: result.length, source: index })
        continue
      }

      const blockHtml = matchBlockHtml(source, index)
      if (blockHtml) {
        result += transport.create('block-html', blockHtml)
        index += blockHtml.length
        envelopeEnds?.push({ encoded: result.length, source: index })
        continue
      }
    }

    // Keep authored random-envelope prefixes literal, including after edits and in HTML-free documents.
    if (source.startsWith(transport.authoredPrefix, index)) {
      const authoredEnd = source.indexOf(']]', index + transport.authoredPrefix.length)
      const authoredOccurrence =
        authoredEnd === -1 ? transport.authoredPrefix : source.slice(index, authoredEnd + 2)
      result += transport.create('literal', authoredOccurrence)
      index += authoredOccurrence.length
      envelopeEnds?.push({ encoded: result.length, source: index })
      continue
    }

    if (source[index] === '<' && source.startsWith('](', index - 2)) {
      // A <...> right after "](" is a link or image destination, not inline html.
      LINK_DESTINATION_PATTERN.lastIndex = index
      const destination = LINK_DESTINATION_PATTERN.exec(source)?.[0]
      if (destination) {
        result += destination
        index += destination.length
        continue
      }
    }

    if (source[index] === '<' && !isEscaped(source, index)) {
      if (htmlSuperscriptLinks) {
        const superscriptLink = matchHtmlSuperscriptLinkSource(source, index)
        if (superscriptLink) {
          result += transport.create('html-superscript-link', JSON.stringify(superscriptLink.value))
          index = superscriptLink.end
          envelopeEnds?.push({ encoded: result.length, source: index })
          continue
        }
      }
      // An unterminated comment cannot match; later tags must still be encoded.
      const inlineHtml =
        source.startsWith('<!--', index) && index + 4 > lastCommentClose
          ? null
          : (source.slice(index).match(INLINE_HTML_PATTERN)?.[0] ?? null)
      if (inlineHtml) {
        result += transport.create('inline-html', inlineHtml)
        index += inlineHtml.length
        envelopeEnds?.push({ encoded: result.length, source: index })
        continue
      }
    }

    // Encode document links only after excluding fenced and inline code from semantic preprocessing.
    if (source[index] === '[' && source[index + 1] === '[' && !isEscaped(source, index)) {
      if (nextDocLinkClose !== -1 && nextDocLinkClose < index + 2) {
        nextDocLinkClose = source.indexOf(']]', index + 2)
      }
      const closingIndex = nextDocLinkClose
      if (closingIndex !== -1) {
        const rawTarget = source.slice(index + 2, closingIndex)
        const link = parseMarkdownDocLink(rawTarget)
        if (link && !isReservedRichMarkdownTransportBody(rawTarget)) {
          result += transport.create(
            'document-link',
            formatMarkdownDocLinkBody(link.target, link.alias)
          )
          index = closingIndex + 2
          envelopeEnds?.push({ encoded: result.length, source: index })
          continue
        }
      }
    }

    result += source[index]
    index += 1
  }

  return result
}
