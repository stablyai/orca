import { decodeHtmlEntities, type MarkdownToken } from '@tiptap/core'
import {
  findMarkdownLineEnd,
  getMarkdownFenceRanges,
  isInsideMarkdownFenceRange,
  skipMarkdownLineBreak,
  type MarkdownFenceRanges
} from '../../../../../../shared/markdown/markdown-fence-scanner'
import { hasTagInNestedFence, maskMarkdownCodeTags } from '#shared/markdown/markdown-code-mask'

// Match the slash menu and toolbar’s heading scales.
export type ToggleHeadingVariant =
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'heading-4'
  | 'heading-5'

export const TOGGLE_HEADING_VARIANTS: readonly ToggleHeadingVariant[] = [
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5'
]

export function parseToggleHeadingVariant(value: unknown): ToggleHeadingVariant | null {
  return typeof value === 'string' &&
    TOGGLE_HEADING_VARIANTS.includes(value as ToggleHeadingVariant)
    ? (value as ToggleHeadingVariant)
    : null
}

export type DetailsHtmlToken = MarkdownToken & {
  attributes?: Record<string, unknown>
  bodyTokens?: MarkdownToken[]
  summaryTokens?: MarkdownToken[]
  summaryHtml?: string
}

export type DetailsHtmlBlock = {
  raw: string
  openingAttributes: string
  inner: string
}

export type DetailsSummaryHtml = {
  attributes: string
  content: string
  rawLength: number
}

export function escapeDetailsHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function parseDetailsAttributes(rawAttributes: string): Record<string, unknown> {
  // Match validation’s whitespace rules around = or editable toggles lose heading variants.
  const variantMatch = rawAttributes.match(
    /\sdata-orca-toggle\s*=\s*(?:"(heading-[1-5])"|'(heading-[1-5])'|(heading-[1-5]))(?:\s|$)/i
  )
  return {
    open: /\sopen(?:\s|=|$)/i.test(rawAttributes),
    plain: !/\sclass\s*=/i.test(rawAttributes),
    variant: parseToggleHeadingVariant(
      (variantMatch?.[1] ?? variantMatch?.[2] ?? variantMatch?.[3])?.toLowerCase()
    )
  }
}

const PARAGRAPH_OR_BREAK_TAG = /<p\b[^>]*>|<\/p>|<br\s*\/?>/gi

// Only after a blank line is indentation Markdown (code, a list); before one it is HTML layout.
const BLANK_LINES_BEFORE_TEXT = /^[ \t]*\r?\n(?:[ \t]*\r?\n)+(?=[ \t]*[^\s<])/

export function detailsBodyHtmlToMarkdown(body: string): string {
  const blankLines = BLANK_LINES_BEFORE_TEXT.exec(body)?.[0]
  const trimBody = (text: string): string =>
    blankLines === undefined ? text.trim() : text.slice(blankLines.length).trimEnd()
  if (body.search(PARAGRAPH_OR_BREAK_TAG) === -1) {
    return trimBody(body)
  }
  let markdown = ''
  let copied = 0
  for (const tag of maskMarkdownCodeTags(body).matchAll(PARAGRAPH_OR_BREAK_TAG)) {
    markdown += body.slice(copied, tag.index)
    markdown += /^<p/i.test(tag[0]) ? '' : tag[0].startsWith('</') ? '\n\n' : '\n'
    copied = tag.index + tag[0].length
  }
  return trimBody(markdown + body.slice(copied))
}

export function renderDetailsOpeningTag(attrs: Record<string, unknown> | undefined): string {
  // Linear and GitHub text must not gain Orca's class just because it was edited here.
  const attributes = attrs?.plain === true ? ['<details'] : ['<details class="orca-details"']

  const variant = parseToggleHeadingVariant(attrs?.variant)
  if (variant) {
    attributes.push(`data-orca-toggle="${variant}"`)
  }

  if (attrs?.open === true) {
    attributes.push('open')
  }

  return `${attributes.join(' ')}>`
}

// Bound recursive rescanning to avoid stack exhaustion and quadratic work on pathological nesting.
const MAX_DETAILS_NESTING_LEVELS = 16

export function createDetailsMatcher(content: string): (start: number) => DetailsHtmlBlock | null {
  let fenceRanges: MarkdownFenceRanges | undefined
  return (start) =>
    /^<details\b[^>]*>/i.test(content.slice(start))
      ? matchDetailsHtmlBlock(content, start, (fenceRanges ??= getMarkdownFenceRanges(content)))
      : null
}

// A details title is its own inline context, so backticks must not pair across </summary>.
function maskDetailsHtmlCodeTags(content: string, inlineOnly = false): string {
  const fenceRanges = getMarkdownFenceRanges(content)
  let masked = ''
  let index = 0
  while (index < content.length) {
    const segment = content.slice(index)
    const maskedSegment = maskMarkdownCodeTags(segment, inlineOnly)
    let searchFrom = 0
    let summaryStart = -1
    for (;;) {
      const found = indexOfAsciiIgnoreCase(segment, '<summary', searchFrom)
      if (found === -1) {
        break
      }
      if (!isInsideMarkdownFenceRange(index + found, fenceRanges) && maskedSegment[found] === '<') {
        summaryStart = found
        break
      }
      searchFrom = found + 1
    }
    if (summaryStart === -1) {
      return masked + maskedSegment
    }
    const summary = extractDetailsSummaryHtml(segment.slice(summaryStart))
    if (!summary) {
      return masked + maskedSegment
    }
    const summaryEnd = summaryStart + summary.rawLength
    masked += maskMarkdownCodeTags(segment.slice(0, summaryStart), inlineOnly)
    masked += maskMarkdownCodeTags(segment.slice(summaryStart, summaryEnd), inlineOnly)
    index += summaryEnd
  }
  return masked
}

// The tokenizer passes the remaining document for every toggle. Grow the masked
// prefix geometrically so we keep Markdown context without scanning every suffix.
function createInlineCodeTagCheck(content: string, start: number): (index: number) => boolean {
  let end = start
  let masked = ''
  return (index) => {
    if (index >= end) {
      end = findMarkdownLineEnd(content, Math.max(index, start + 2 * (end - start)))
      // The next line can mark the current one as a table header.
      const lookahead = findMarkdownLineEnd(content, skipMarkdownLineBreak(content, end))
      masked = maskDetailsHtmlCodeTags(content.slice(start, lookahead), true)
    }
    return masked[index - start] !== '<'
  }
}

export function matchDetailsHtmlBlock(
  content: string,
  start: number,
  precomputedFenceRanges?: MarkdownFenceRanges
): DetailsHtmlBlock | null {
  const openingMatch = content.slice(start).match(/^<details\b[^>]*>/i)
  if (!openingMatch || !/<\/details\b/i.test(content.slice(start))) {
    return null
  }

  const detailsTagPattern = /<\/?details\b[^>]*>/gi
  detailsTagPattern.lastIndex = start
  const fenceRanges = precomputedFenceRanges ?? getMarkdownFenceRanges(content)

  const isInlineCodeTag = createInlineCodeTagCheck(content, start)
  let depth = 0
  let canBeEditable = true

  for (;;) {
    const tagMatch = detailsTagPattern.exec(content)
    if (!tagMatch) {
      return null
    }

    const tag = tagMatch[0]
    if (
      tagMatch.index !== start &&
      (isInsideMarkdownFenceRange(tagMatch.index, fenceRanges) ||
        (canBeEditable && isInlineCodeTag(tagMatch.index)))
    ) {
      continue
    }

    const isClosingTag = /^<\/details\b/i.test(tag)

    if (isClosingTag) {
      depth -= 1
      if (depth === 0) {
        const closingEnd = tagMatch.index + tag.length
        return {
          raw: content.slice(start, closingEnd),
          openingAttributes: openingMatch[0].replace(/^<details\b/i, '').replace(/>$/u, ''),
          inner: content.slice(start + openingMatch[0].length, tagMatch.index)
        }
      }
    } else {
      depth += 1
      // Too deep to edit, so an unclosed section need not mask the rest of the file.
      canBeEditable &&= depth <= MAX_DETAILS_NESTING_LEVELS
    }
  }
}

function hasOnlySupportedDetailsAttributes(rawAttributes: string): boolean {
  return (
    rawAttributes
      .replace(/\s+open(?:\s*=\s*(?:""|"open"|''|'open'|open))?(?=\s|$)/giu, '')
      // HTML attribute names ignore case; class tokens do not.
      .replace(
        /\s+[cC][lL][aA][sS][sS]\s*=\s*(?:"orca-details"|'orca-details'|orca-details)(?=\s|$)/gu,
        ''
      )
      .replace(
        /\s+data-orca-toggle\s*=\s*(?:"heading-[1-5]"|'heading-[1-5]'|heading-[1-5])(?=\s|$)/giu,
        ''
      )
      .trim() === ''
  )
}

export function normalizeDetailsOpeningTag(fragment: string): string {
  const match = fragment.match(/^<details(\s[^<>]*)?>$/i)
  const attributes = match?.[1] ?? ''
  if (!match || !hasOnlySupportedDetailsAttributes(attributes)) {
    return fragment
  }
  return renderDetailsOpeningTag(parseDetailsAttributes(attributes))
}

function hasOnlyPlainParagraphAndBreakTags(content: string): boolean {
  return !/<p\b(?!\s*>)[^>]*>|<br\b(?!\s*\/?>)[^>]*>/iu.test(content)
}

export function extractDetailsSummaryHtml(inner: string): DetailsSummaryHtml | null {
  let startIndex = 0
  while (startIndex < inner.length && isHtmlWhitespace(inner.charCodeAt(startIndex))) {
    startIndex++
  }

  const tagName = '<summary'
  if (!startsWithAsciiIgnoreCase(inner, tagName, startIndex)) {
    return null
  }
  if (isHtmlTagNamePart(inner.charCodeAt(startIndex + tagName.length))) {
    return null
  }

  const openingEndIndex = inner.indexOf('>', startIndex + tagName.length)
  if (openingEndIndex === -1) {
    return null
  }
  const closingTag = '</summary>'
  const closingStartIndex = indexOfAsciiIgnoreCase(inner, closingTag, openingEndIndex + 1)
  if (closingStartIndex === -1) {
    return null
  }

  return {
    attributes: inner.slice(startIndex + tagName.length, openingEndIndex),
    content: inner.slice(openingEndIndex + 1, closingStartIndex),
    rawLength: closingStartIndex + closingTag.length
  }
}

function isHtmlWhitespace(code: number): boolean {
  return code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32
}

function indexOfAsciiIgnoreCase(value: string, search: string, fromIndex: number): number {
  const lastStart = value.length - search.length
  for (let index = Math.max(0, fromIndex); index <= lastStart; index++) {
    if (startsWithAsciiIgnoreCase(value, search, index)) {
      return index
    }
  }
  return -1
}

function startsWithAsciiIgnoreCase(value: string, search: string, startIndex: number): boolean {
  if (startIndex < 0 || startIndex + search.length > value.length) {
    return false
  }
  for (let index = 0; index < search.length; index++) {
    if (toLowerAsciiCode(value.charCodeAt(startIndex + index)) !== search.charCodeAt(index)) {
      return false
    }
  }
  return true
}

function toLowerAsciiCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code
}

function isHtmlTagNamePart(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    code === 95 ||
    (code >= 97 && code <= 122)
  )
}

const HTML_TAG = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/

// Remove editable nested toggles before scanning this body’s raw tags; null means a nested toggle is unsupported.
function stripEditableNestedDetails(
  bodyHtml: string,
  maskedBody: string | null,
  nestingLevel: number
): string | null {
  const tagSource = maskedBody ?? bodyHtml
  let result = ''
  let index = 0
  // Share fence ranges so sibling toggles cannot rescan the entire body per sibling.
  let fenceRanges: MarkdownFenceRanges | null = null

  for (;;) {
    const nestedStart = indexOfAsciiIgnoreCase(tagSource, '<details', index)
    if (nestedStart === -1) {
      return result + tagSource.slice(index)
    }

    // An indented section can belong to a list item, which cannot hold a toggle.
    if (maskedBody !== null && nestedStart > 0 && bodyHtml[nestedStart - 1] !== '\n') {
      return null
    }

    if (nestingLevel >= MAX_DETAILS_NESTING_LEVELS) {
      return null
    }

    fenceRanges ??= getMarkdownFenceRanges(bodyHtml)
    const nested = matchDetailsHtmlBlock(bodyHtml, nestedStart, fenceRanges)
    if (!nested) {
      return null
    }
    const nestedEnd = nestedStart + nested.raw.length
    const maskedNested = maskedBody?.slice(nestedStart, nestedEnd) ?? null
    if (!hasOnlyEditableTags(nested, maskedNested, nestingLevel + 1)) {
      return null
    }

    result += tagSource.slice(index, nestedStart)
    index = nestedEnd
  }
}

// A masked source is `block.raw` with its code hidden.
function hasOnlyEditableTags(
  block: DetailsHtmlBlock,
  maskedRaw: string | null,
  nestingLevel: number
): boolean {
  if (!hasOnlySupportedDetailsAttributes(block.openingAttributes)) {
    return false
  }

  const summary = extractDetailsSummaryHtml(block.inner)
  if (!summary) {
    return false
  }

  if (summary.attributes.trim()) {
    return false
  }

  const summaryTags =
    maskedRaw === null ? summary.content : maskMarkdownCodeTags(summary.content, true)
  if (HTML_TAG.test(summaryTags)) {
    return false
  }

  const bodyStart = `<details${block.openingAttributes}>`.length + summary.rawLength
  const body = block.inner.slice(summary.rawLength)
  const maskedBody = maskedRaw?.slice(bodyStart, bodyStart + body.length) ?? null
  // A title's backtick paired into the body and changed which of its tags count as code.
  if (
    maskedRaw !== null &&
    maskedRaw[bodyStart - '</summary>'.length] !== '<' &&
    maskDetailsHtmlCodeTags(body) !== maskedBody
  ) {
    return false
  }
  const bodyHtml = stripEditableNestedDetails(body, maskedBody, nestingLevel)
  if (bodyHtml === null) {
    return false
  }

  if (maskedRaw !== null) {
    // A toggle would rewrite these, and the changed HTML would lock the whole file to code mode.
    return (
      !HTML_TAG.test(bodyHtml) &&
      // The title is decoded before it is parsed, so an escaped tag outside code would be dropped.
      !HTML_TAG.test(decodeHtmlEntities(summaryTags)) &&
      !`${summaryTags}${bodyHtml}`.includes('<!--') &&
      block.inner.includes('<summary>') &&
      block.inner.includes('</summary>') &&
      block.raw.endsWith('</details>')
    )
  }

  if (!hasOnlyPlainParagraphAndBreakTags(bodyHtml)) {
    return false
  }

  const allowedHtmlRemoved = bodyHtml.replace(/<\/?p\b[^>]*>/gi, '').replace(/<br\s*\/?>/gi, '')

  return !HTML_TAG.test(allowedHtmlRemoved)
}

export function isEditableDetailsHtmlBlock(
  block: DetailsHtmlBlock,
  allowTagsInCode = true
): boolean {
  if (hasOnlyEditableTags(block, null, 1)) {
    // Opening the section would strip these tags from the nested code sample.
    return !hasTagInNestedFence(block.inner, PARAGRAPH_OR_BREAK_TAG)
  }
  if (!allowTagsInCode) {
    return false
  }
  const maskedRaw = maskDetailsHtmlCodeTags(block.raw)
  return maskedRaw !== block.raw && hasOnlyEditableTags(block, maskedRaw, 1)
}
