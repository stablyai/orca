import {
  createDetailsMatcher,
  isEditableDetailsHtmlBlock,
  matchDetailsHtmlBlock
} from '../details/details-markdown-html'
import {
  formatMarkdownDocLinkBody,
  parseMarkdownDocLink,
  type ParsedMarkdownDocLink
} from '../../markdown/documents/markdown-doc-links'
import { createInlineHtmlEndFinder } from '../../markdown/source-scanning/markdown-inline-html-scanner'
import { normalizeMarkdownReferenceLinks } from '../../markdown/source-scanning/markdown-reference-link-normalization'
import { FULL_ROUND_TRIP_MAX_CODE_UNITS } from '../../markdown/render-mode/markdown-rich-size-limit'
import type { RichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { isReservedRichMarkdownTransportBody } from '../document/rich-markdown-source-transport'
import {
  matchHtmlSuperscriptLinkSource,
  type HtmlSuperscriptLinkSource
} from '../citations/rich-markdown-html-superscript-link-source'
import { cutColumns } from '../lists/rich-markdown-ordered-item-dedent'
import { createListContentColumnReader } from './markdown-list-content-column'
import { maskMarkdownCodeTags } from '#shared/markdown/markdown-code-mask'
import {
  hasBacktick,
  hasClosingFenceSuffix,
  skipMarkdownLineBreak
} from '#shared/markdown/markdown-fence-scanner'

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

// Saving rewrites these, and the changed HTML would lock the file to code mode: paragraph tags,
// comments, padded or uppercase tags, and a nested toggle that a list above it could take in.
const REWRITTEN_TOGGLE_HTML =
  /<\/?p\b|<br\b|<!--|<(?:\/?summary|\/details)\s+>|\n[ \t]+<details\b|\S[ \t]*\n<details\b/i
const TOGGLE_TAG = /<\/?(?:details|summary)\b/gi
const BARE_LIST_MARKER = /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]*)+(?:\[[ xX]\][ \t]*)?$/

/** A toggle in a list item: its source end, and its HTML without the item's indent if it is editable. */
function matchListItemToggle(
  source: string,
  index: number,
  column: number,
  matchDetails: ReturnType<typeof createDetailsMatcher>
): { end: number; html: string | null } | null {
  const indent = /^ */.exec(source.slice(index, index + column + 4))![0].length
  const start = index + indent
  // Four columns past the item's text is code.
  if (column === 0 || indent < column || indent > column + 3 || source[start] !== '<') {
    return null
  }
  const raw = matchDetails(start)?.raw
  if (!raw) {
    return null
  }
  const end = start + raw.length
  // The envelope hides its text from marked, which would otherwise drop a CRLF's CR.
  const lines = raw.split(/\r?\n/)
  // A line left of the opening tag can end the list item, and cutting the tag's indent from the
  // lines would turn indented code into prose.
  if (
    source.slice(end, findLineEnd(source, end)).trim() !== '' ||
    lines.some((line, i) => i > 0 && line.trim() !== '' && cutColumns(line).width < indent)
  ) {
    return { end, html: null }
  }
  const html = lines.map((line, i) => (i > 0 ? cutColumns(line, indent).rest : line)).join('\n')
  const toggle = matchDetailsHtmlBlock(html, 0)
  const masked = maskMarkdownCodeTags(html)
  const isEditable =
    toggle?.raw === html &&
    isEditableDetailsHtmlBlock(toggle) &&
    !REWRITTEN_TOGGLE_HTML.test(masked) &&
    !masked.match(TOGGLE_TAG)?.some((tag) => tag !== tag.toLowerCase())
  return { end, html: isEditable ? html : null }
}

type RawMarkdownHtmlEncodeOptions = { htmlSuperscriptLinks?: boolean }

type RawMarkdownAtomScan = {
  readonly htmlSuperscriptLinks: boolean
  readonly findInlineHtmlEnd: (index: number) => number | null
  nextDocLinkClose: number
}

type RawMarkdownAtom =
  | { kind: 'html-superscript-link'; end: number; superscriptLink: HtmlSuperscriptLinkSource }
  | { kind: 'inline-html'; end: number }
  | { kind: 'document-link'; end: number; link: ParsedMarkdownDocLink }

export function createRawMarkdownAtomScan(
  source: string,
  { htmlSuperscriptLinks = false }: RawMarkdownHtmlEncodeOptions
): RawMarkdownAtomScan {
  return {
    htmlSuperscriptLinks,
    findInlineHtmlEnd: createInlineHtmlEndFinder(source),
    nextDocLinkClose: 0
  }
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
    const end = scan.findInlineHtmlEnd(index)
    return end === null ? null : { kind: 'inline-html', end }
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
    return link && !isReservedRichMarkdownTransportBody(rawTarget)
      ? { kind: 'document-link', end: closingIndex + 2, link }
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

/** Encode a whole document that is being loaded into the codec's editor. */
export function encodeLoadedMarkdownForRichEditor(
  content: string,
  codec: RichMarkdownEditorCodec,
  options: RawMarkdownHtmlEncodeOptions = {}
): string {
  // Past this size, a document with any editable toggle opens only in code mode, so add none.
  codec.allowTagsInDetailsCode = content.length <= FULL_ROUND_TRIP_MAX_CODE_UNITS
  return encodeRawMarkdownHtmlForRichEditor(content, codec, options)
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

function formatRawMarkdownAtomBody(source: string, start: number, atom: RawMarkdownAtom): string {
  switch (atom.kind) {
    case 'html-superscript-link':
      return JSON.stringify(atom.superscriptLink)
    case 'inline-html':
      return source.slice(start, atom.end)
    case 'document-link':
      return formatMarkdownDocLinkBody(atom.link.target, atom.link.alias)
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
  const matchDetails = createDetailsMatcher(source)
  const atomScan = createRawMarkdownAtomScan(source, options)
  const { transport } = codec
  let index = 0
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
  // Paragraph end past which each failed run length is known to have no closer.
  const unclosedRunParagraphEnds = new Map<number, number>()
  const readListContentColumn = createListContentColumnReader()
  let listContentColumn = 0
  let htmlToggleEnd = 0

  while (index < source.length) {
    const isLineStart = index === 0 || source[index - 1] === '\n'
    let isFenceLine = false
    if (isLineStart) {
      if (activeFence === null) {
        listContentColumn = readListContentColumn(
          source.slice(index, findLineContentEnd(source, index))
        )
      }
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

    if (isLineStart) {
      const detailsHtml = matchDetails(index)
      if (detailsHtml && isEditableDetailsHtmlBlock(detailsHtml, codec.allowTagsInDetailsCode)) {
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

      // Inside a toggle that stays HTML, nested ones do too.
      const listToggle =
        codec.allowTagsInDetailsCode && index >= htmlToggleEnd
          ? matchListItemToggle(source, index, listContentColumn, matchDetails)
          : null
      if (listToggle?.html) {
        // A table or a line of text directly above could take in the envelope. Under a bare
        // marker nothing can, and a blank line there would end the item.
        const lineAbove = source.slice(source.lastIndexOf('\n', index - 2) + 1, index).trimEnd()
        const gap = lineAbove === '' || BARE_LIST_MARKER.test(lineAbove) ? '' : '\n'
        // Every list tokenizer keeps a one-line envelope whole; raw toggle lines would be split.
        result +=
          gap + ' '.repeat(listContentColumn) + transport.create('block-html', listToggle.html)
        index = listToggle.end
        envelopeEnds?.push({ encoded: result.length, source: index })
        continue
      }
      htmlToggleEnd = listToggle?.end ?? htmlToggleEnd

      const blockHtml = matchBlockHtml(source, index)
      if (blockHtml) {
        // An unindented envelope would end the list item, so the item's indentation stays outside it.
        result +=
          ' '.repeat(listContentColumn) +
          transport.create('block-html', cutColumns(blockHtml, listContentColumn).rest)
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

    // Match atoms only after excluding fenced and inline code from semantic preprocessing.
    const atom = matchRawMarkdownAtomAt(source, index, atomScan)
    if (atom) {
      result += transport.create(atom.kind, formatRawMarkdownAtomBody(source, index, atom))
      index = atom.end
      envelopeEnds?.push({ encoded: result.length, source: index })
      continue
    }

    result += source[index]
    index += 1
  }

  return result
}
