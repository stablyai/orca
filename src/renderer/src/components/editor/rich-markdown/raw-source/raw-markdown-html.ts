import { createDetailsMatcher, isEditableDetailsHtmlBlock } from '../details/details-markdown-html'
import {
  formatMarkdownDocLinkBody,
  parseMarkdownDocLink
} from '../../markdown/documents/markdown-doc-links'
import { normalizeMarkdownReferenceLinks } from '../../markdown/source-scanning/markdown-reference-link-normalization'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { isReservedRichMarkdownTransportBody } from '../document/rich-markdown-source-transport'
import { matchHtmlSuperscriptLinkSource } from '../citations/rich-markdown-html-superscript-link-source'

const INLINE_HTML_PATTERN = /^<!--[\s\S]*?-->|^<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/
const BLANK_LINE = /\n[ \t\r]*\n/y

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

function markdownDestinationMarker(content: string, start: number): number {
  let marker = start - 1
  while (content[marker] === ' ' || content[marker] === '\t') {
    marker -= 1
  }
  return content[marker - 1] === ']' && !isEscaped(content, marker - 1) ? marker : -1
}

export function encodeRawMarkdownHtmlForRichEditor(
  content: string,
  codec: RichMarkdownEditorCodec,
  { htmlSuperscriptLinks = false }: { htmlSuperscriptLinks?: boolean } = {}
): string {
  const normalizedContent = normalizeMarkdownReferenceLinks(content, codec.marked)
  const matchDetails = createDetailsMatcher(normalizedContent)
  const lastCommentClose = normalizedContent.lastIndexOf('-->')
  const { transport } = codec
  let referenceDestinations: Set<string> | undefined
  const isAngleDestination = (raw: string, start: number): boolean => {
    const marker = markdownDestinationMarker(normalizedContent, start)
    if (normalizedContent[marker] === '(') {
      const { tokenizer } = new codec.marked.Lexer().options
      for (let label = marker - 2; label >= 0; label -= 1) {
        if (normalizedContent[label] === '\n') {
          BLANK_LINE.lastIndex = label
          if (BLANK_LINE.test(normalizedContent)) {
            break
          }
        }
        if (normalizedContent[label] === '[' && !isEscaped(normalizedContent, label)) {
          const token = tokenizer?.link(normalizedContent.slice(label))
          if (token && label + token.raw.length >= start + raw.length) {
            return true
          }
        }
      }
      return false
    }
    if (normalizedContent[marker] === ':') {
      referenceDestinations ??= new Set(
        Object.values(codec.marked.lexer(content).links).map(({ href }) => href)
      )
      return referenceDestinations.has(raw.slice(1, -1))
    }
    return false
  }
  let index = 0
  let nextDocLinkClose = 0
  let activeFence: '`' | '~' | null = null
  let activeFenceLength = 0
  let result = ''
  const nonWhitespace = /\S/g
  const fencePrefix = /(`{3,}|~{3,})/y
  let fenceProbe = -1
  let fenceMatch: RegExpExecArray | null = null

  while (index < normalizedContent.length) {
    const isLineStart = index === 0 || normalizedContent[index - 1] === '\n'
    if (isLineStart) {
      // Reuse the lookahead across blank lines, preserving cross-line fence semantics.
      if (index > fenceProbe) {
        nonWhitespace.lastIndex = index
        fenceProbe = nonWhitespace.exec(normalizedContent)?.index ?? normalizedContent.length
        fencePrefix.lastIndex = fenceProbe
        fenceMatch = fencePrefix.exec(normalizedContent)
      }
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0] as '`' | '~'
        const fenceLength = fenceMatch[1].length
        if (activeFence === null) {
          activeFence = fenceChar
          activeFenceLength = fenceLength
        } else if (activeFence === fenceChar && fenceLength >= activeFenceLength) {
          activeFence = null
          activeFenceLength = 0
        }
      }
    }

    if (activeFence) {
      const nextChar = normalizedContent[index]
      result += nextChar
      index += 1
      continue
    }

    if (normalizedContent[index] === '`') {
      let tickCount = 0
      while (normalizedContent[index + tickCount] === '`') {
        tickCount += 1
      }

      // CommonMark closes inline code only on an exact-length backtick run.
      let searchFrom = index + tickCount
      let closingIndex = -1
      while (searchFrom < normalizedContent.length) {
        const candidate = normalizedContent.indexOf('`'.repeat(tickCount), searchFrom)
        if (candidate === -1) {
          break
        }
        if (
          (candidate === 0 || normalizedContent[candidate - 1] !== '`') &&
          normalizedContent[candidate + tickCount] !== '`'
        ) {
          closingIndex = candidate
          break
        }
        searchFrom = candidate + 1
      }

      if (closingIndex !== -1) {
        const rawSpan = normalizedContent.slice(index, closingIndex + tickCount)
        result += rawSpan
        index = closingIndex + tickCount
        continue
      }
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
      // A destination such as <with space.md> can look like a tag to the HTML matcher.
      if (inlineHtml && (inlineHtml.startsWith('<!--') || !isAngleDestination(inlineHtml, index))) {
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
