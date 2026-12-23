import { markdownColumnWidth } from '../../markdown/source-scanning/markdown-column-width'
import { createNestedCodeEndCursor } from './nested-markdown-code-lines'
import { findLineEnd, findLineContentEnd, matchBlockHtml } from './raw-markdown-html-line'
import { createDetailsMatcher, isEditableDetailsHtmlBlock } from '../details/details-markdown-html'
import { parseMarkdownDocLink } from '../../markdown/documents/markdown-doc-links'
import { normalizeMarkdownReferenceLinks } from '../../markdown/source-scanning/markdown-reference-link-normalization'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { isReservedRichMarkdownTransportBody } from '../document/rich-markdown-source-transport'
import {
  matchHtmlSuperscriptLinkSource,
  type HtmlSuperscriptLinkSource
} from '../citations/rich-markdown-html-superscript-link-source'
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

type RawMarkdownHtmlEncodeOptions = { htmlSuperscriptLinks?: boolean }

type RawMarkdownAtomScan = {
  readonly htmlSuperscriptLinks: boolean
  readonly lastCommentClose: number
  nextDocLinkClose: number
}

type RawMarkdownSource = RawMarkdownAtom | { kind: 'literal' | 'block-html'; end: number }

type RawMarkdownAtom =
  | { kind: 'html-superscript-link'; end: number; superscriptLink: HtmlSuperscriptLinkSource }
  | { kind: 'inline-html'; end: number }
  | { kind: 'document-link'; end: number }

export function createRawMarkdownAtomScan(
  source: string,
  { htmlSuperscriptLinks = false }: RawMarkdownHtmlEncodeOptions
): RawMarkdownAtomScan {
  return { htmlSuperscriptLinks, lastCommentClose: source.lastIndexOf('-->'), nextDocLinkClose: 0 }
}

/** Match an inline source the reader encodes as one envelope, so markdown splitting never sees inside it. */
export function matchRawMarkdownAtomAt(
  source: string,
  index: number,
  scan: RawMarkdownAtomScan
): RawMarkdownAtom | null {
  if (source[index] === '<' && !isEscaped(source, index)) {
    if (scan.htmlSuperscriptLinks) {
      const superscriptLink = matchHtmlSuperscriptLinkSource(source, index)
      if (superscriptLink) {
        return {
          kind: 'html-superscript-link',
          end: superscriptLink.end,
          superscriptLink: superscriptLink.value
        }
      }
    }
    // An unterminated comment cannot match; later tags must still be encoded.
    if (source.startsWith('<!--', index) && index + 4 > scan.lastCommentClose) {
      return null
    }
    const inlineHtml = source.slice(index).match(INLINE_HTML_PATTERN)?.[0]
    return inlineHtml ? { kind: 'inline-html', end: index + inlineHtml.length } : null
  }

  if (source[index] === '[' && source[index + 1] === '[' && !isEscaped(source, index)) {
    if (scan.nextDocLinkClose !== -1 && scan.nextDocLinkClose < index + 2) {
      scan.nextDocLinkClose = source.indexOf(']]', index + 2)
    }
    const closingIndex = scan.nextDocLinkClose
    if (closingIndex === -1) {
      return null
    }
    const rawTarget = source.slice(index + 2, closingIndex)
    const link = parseMarkdownDocLink(rawTarget)
    return link && !isReservedRichMarkdownTransportBody(rawTarget.trimStart())
      ? { kind: 'document-link', end: closingIndex + 2 }
      : null
  }
  return null
}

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

function formatRawMarkdownAtomBody(source: string, start: number, atom: RawMarkdownSource): string {
  switch (atom.kind) {
    case 'html-superscript-link':
      return JSON.stringify(atom.superscriptLink)
    case 'literal':
    case 'block-html':
    case 'inline-html':
      return source.slice(start, atom.end)
    case 'document-link':
      return source.slice(start + 2, atom.end - 2)
  }
}

// A module function, not a closure: capturing the encoder's loop state would heap-allocate it.
function findParagraphEnd(
  source: string,
  index: number,
  paragraphBreak: RegExp,
  paragraphEnd: number
): number {
  if (index <= paragraphEnd) {
    return paragraphEnd
  }
  paragraphBreak.lastIndex = index
  return paragraphBreak.exec(source)?.index ?? source.length
}

function encodeMarkdownSource(
  source: string,
  codec: RichMarkdownEditorCodec,
  options: RawMarkdownHtmlEncodeOptions,
  envelopeEnds?: RawMarkdownHtmlEnvelopeEnd[]
): string {
  let codeEndAt: ((offset: number) => number) | undefined
  const matchDetails = createDetailsMatcher(source)
  const atomScan = createRawMarkdownAtomScan(source, options)
  const { transport } = codec
  // A literal with this editor’s key cannot be distinguished from generated text in a code token.
  if (source.includes(transport.authoredPrefix)) {
    codec.hasAuthoredEnvelopes = true
  }
  let index = 0
  let activeFence: '`' | '~' | null = null
  let activeFenceLength = 0
  let openingColumn = 0
  let crossedIndentedFence = false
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
  // Paragraph end past which each failed run length is known to have no closer.
  const unclosedRunParagraphEnds = new Map<number, number>()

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
            openingColumn = markdownColumnWidth(source.slice(index, infoStart - fenceLength))
            crossedIndentedFence = false
            isFenceLine = true
          }
        } else if (
          // A list marker can start a fence line but never closes one.
          fenceMatch[0].length === fenceLength &&
          activeFence === fenceChar &&
          fenceLength >= activeFenceLength &&
          hasClosingFenceSuffix(source, infoStart, lineContentEnd)
        ) {
          // Lists strip at most the opener's indent. Four more columns are code.
          if (markdownColumnWidth(source.slice(index, fenceProbe)) > openingColumn + 3) {
            crossedIndentedFence = true
          } else {
            activeFence = null
            activeFenceLength = 0
            isFenceLine = true
          }
        }
      }
      // An unclosed example in a list must not hide markup after the list.
      if (activeFence && crossedIndentedFence && fenceProbe - index < openingColumn) {
        const prefix = source.slice(index, fenceProbe)
        if (!prefix.includes('\n') && markdownColumnWidth(prefix) < openingColumn) {
          activeFence = null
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
      // Like tiptap's table pipe preprocessor and marked, an escaped backtick is literal and opens nothing.
      if (isEscaped(source, index)) {
        result += '`'
        index += 1
        continue
      }
      let tickCount = 0
      while (source[index + tickCount] === '`') {
        tickCount += 1
      }

      if (index > lineEnd) {
        lineEnd = findLineEnd(source, index)
      }
      // CommonMark closes inline code only on an exact-length backtick run in the same paragraph.
      // A later opener searches a suffix of a failed same-length search, so skipping keeps escaped runs linear.
      let searchFrom =
        index < (unclosedRunParagraphEnds.get(tickCount) ?? -1) ? source.length : index + tickCount
      let closingIndex = -1
      while (searchFrom < source.length) {
        const candidate = source.indexOf('`'.repeat(tickCount), searchFrom)
        if (candidate === -1) {
          break
        }
        if (candidate > lineEnd) {
          paragraphEnd = findParagraphEnd(source, index, paragraphBreak, paragraphEnd)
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
      paragraphEnd = findParagraphEnd(source, index, paragraphBreak, paragraphEnd)
      unclosedRunParagraphEnds.set(tickCount, paragraphEnd)
      // An unmatched run is literal text; rescanning its tail would pair the wrong backticks.
      result += source.slice(index, index + tickCount)
      index += tickCount
      continue
    }

    let atom: RawMarkdownSource | null = null
    if (isLineStart) {
      const detailsHtml = matchDetails(index)
      if (detailsHtml && isEditableDetailsHtmlBlock(detailsHtml)) {
        // Editable details/summary nodes must bypass raw passthrough or reopen as inert HTML.
        result += detailsHtml.raw
        index += detailsHtml.raw.length
        continue
      }

      const block = detailsHtml?.raw ?? matchBlockHtml(source, index)
      if (block) {
        atom = { kind: 'block-html', end: index + block.length }
      }
    }

    // Keep authored random-envelope prefixes literal, even after edits.
    if (!atom && source.startsWith(transport.authoredPrefix, index)) {
      const prefixEnd = index + transport.authoredPrefix.length
      const close = source.indexOf(']]', prefixEnd)
      atom = { kind: 'literal', end: close === -1 ? prefixEnd : close + 2 }
    }

    atom ??= matchRawMarkdownAtomAt(source, index, atomScan)
    if (atom) {
      const body = formatRawMarkdownAtomBody(source, index, atom)
      // Keep indent and continuation prefixes visible for Marked to remove inside code.
      if ((atom.kind === 'block-html' && /^[ \t]/.test(body)) || body.includes('\n')) {
        codeEndAt ??= createNestedCodeEndCursor(source)
        const end = codeEndAt(index)
        if (end > index) {
          result += source.slice(index, end)
          index = end
          continue
        }
      }
      result += transport.create(atom.kind, body)
      index = atom.end
      envelopeEnds?.push({ encoded: result.length, source: index })
      continue
    }

    result += source[index]
    index += 1
  }

  return result
}
