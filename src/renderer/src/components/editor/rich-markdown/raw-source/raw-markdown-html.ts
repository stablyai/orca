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

// CRLF leaves a trailing \r that the shared fence scanner never sees.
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
  const lineEnd = findLineEnd(content, start)
  const line = content.slice(start, lineEnd)
  return isLineOnlyHtml(line) ? line : null
}

export function encodeRawMarkdownHtmlForRichEditor(
  content: string,
  codec: RichMarkdownEditorCodec,
  { htmlSuperscriptLinks = false }: { htmlSuperscriptLinks?: boolean } = {}
): string {
  const normalizedContent = normalizeMarkdownReferenceLinks(content)
  const matchDetails = createDetailsMatcher(normalizedContent)
  const lastCommentClose = normalizedContent.lastIndexOf('-->')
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

  while (index < normalizedContent.length) {
    const isLineStart = index === 0 || normalizedContent[index - 1] === '\n'
    let isFenceLine = false
    if (isLineStart) {
      // Reuse the lookahead across blank lines; only the line holding the fence toggles state.
      if (index > fenceProbe) {
        nonWhitespace.lastIndex = index
        fenceProbe = nonWhitespace.exec(normalizedContent)?.index ?? normalizedContent.length
        fencePrefix.lastIndex = fenceProbe
        fenceMatch = fencePrefix.exec(normalizedContent)
        fenceLineStart = fenceMatch ? normalizedContent.lastIndexOf('\n', fenceProbe - 1) + 1 : -1
      }
      if (fenceMatch && fenceLineStart === index) {
        const fenceChar = fenceMatch[1][0] as '`' | '~'
        const fenceLength = fenceMatch[1].length
        const infoStart = fenceProbe + fenceMatch[0].length
        const lineContentEnd = findLineContentEnd(normalizedContent, fenceProbe)
        if (activeFence === null) {
          // A backtick in a backtick fence's info string makes the line a paragraph.
          if (fenceChar === '~' || !hasBacktick(normalizedContent, infoStart, lineContentEnd)) {
            activeFence = fenceChar
            activeFenceLength = fenceLength
            isFenceLine = true
          }
        } else if (
          // A list marker can start a fence line but never closes one.
          fenceMatch[0].length === fenceLength &&
          activeFence === fenceChar &&
          fenceLength >= activeFenceLength &&
          hasClosingFenceSuffix(normalizedContent, infoStart, lineContentEnd)
        ) {
          activeFence = null
          activeFenceLength = 0
          isFenceLine = true
        }
      }
    }

    if (activeFence || isFenceLine) {
      // Copy fenced and fence lines whole so a closing fence's backticks cannot open a code span.
      const nextLineStart = skipMarkdownLineBreak(
        normalizedContent,
        findLineEnd(normalizedContent, index)
      )
      result += normalizedContent.slice(index, nextLineStart)
      index = nextLineStart
      continue
    }

    if (normalizedContent[index] === '`') {
      let tickCount = 0
      while (normalizedContent[index + tickCount] === '`') {
        tickCount += 1
      }

      if (index > lineEnd) {
        lineEnd = findLineEnd(normalizedContent, index)
      }
      // CommonMark closes inline code only on an exact-length backtick run in the same paragraph.
      let searchFrom = index + tickCount
      let closingIndex = -1
      while (searchFrom < normalizedContent.length) {
        const candidate = normalizedContent.indexOf('`'.repeat(tickCount), searchFrom)
        if (candidate === -1) {
          break
        }
        if (candidate > lineEnd) {
          if (index > paragraphEnd) {
            paragraphBreak.lastIndex = index
            paragraphEnd = paragraphBreak.exec(normalizedContent)?.index ?? normalizedContent.length
          }
          if (candidate >= paragraphEnd) {
            break
          }
        }
        if (
          (candidate === 0 || normalizedContent[candidate - 1] !== '`') &&
          normalizedContent[candidate + tickCount] !== '`'
        ) {
          closingIndex = candidate
          break
        }
        searchFrom = candidate + tickCount
        while (normalizedContent[searchFrom] === '`') {
          searchFrom += 1
        }
      }

      if (closingIndex !== -1) {
        const rawSpan = normalizedContent.slice(index, closingIndex + tickCount)
        result += rawSpan
        index = closingIndex + tickCount
        continue
      }
      // An unmatched run is literal text; rescanning its tail would pair the wrong backticks.
      result += normalizedContent.slice(index, index + tickCount)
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
        continue
      }

      const blockHtml = matchBlockHtml(normalizedContent, index)
      if (blockHtml) {
        result += transport.create('block-html', blockHtml)
        index += blockHtml.length
        continue
      }
    }

    // Keep authored random-envelope prefixes literal, including after edits and in HTML-free documents.
    if (normalizedContent.startsWith(transport.authoredPrefix, index)) {
      const authoredEnd = normalizedContent.indexOf(']]', index + transport.authoredPrefix.length)
      const authoredOccurrence =
        authoredEnd === -1
          ? transport.authoredPrefix
          : normalizedContent.slice(index, authoredEnd + 2)
      result += transport.create('literal', authoredOccurrence)
      index += authoredOccurrence.length
      continue
    }

    if (normalizedContent[index] === '<' && !isEscaped(normalizedContent, index)) {
      if (htmlSuperscriptLinks) {
        const superscriptLink = matchHtmlSuperscriptLinkSource(normalizedContent, index)
        if (superscriptLink) {
          result += transport.create('html-superscript-link', JSON.stringify(superscriptLink.value))
          index = superscriptLink.end
          continue
        }
      }
      // An unterminated comment cannot match; later tags must still be encoded.
      const inlineHtml =
        normalizedContent.startsWith('<!--', index) && index + 4 > lastCommentClose
          ? null
          : (normalizedContent.slice(index).match(INLINE_HTML_PATTERN)?.[0] ?? null)
      if (inlineHtml) {
        result += transport.create('inline-html', inlineHtml)
        index += inlineHtml.length
        continue
      }
    }

    // Encode document links only after excluding fenced and inline code from semantic preprocessing.
    if (
      normalizedContent[index] === '[' &&
      normalizedContent[index + 1] === '[' &&
      !isEscaped(normalizedContent, index)
    ) {
      if (nextDocLinkClose !== -1 && nextDocLinkClose < index + 2) {
        nextDocLinkClose = normalizedContent.indexOf(']]', index + 2)
      }
      const closingIndex = nextDocLinkClose
      if (closingIndex !== -1) {
        const rawTarget = normalizedContent.slice(index + 2, closingIndex)
        const link = parseMarkdownDocLink(rawTarget)
        if (link && !isReservedRichMarkdownTransportBody(rawTarget)) {
          result += transport.create(
            'document-link',
            formatMarkdownDocLinkBody(link.target, link.alias)
          )
          index = closingIndex + 2
          continue
        }
      }
    }

    const nextChar = normalizedContent[index]
    result += nextChar
    index += 1
  }

  return result
}
