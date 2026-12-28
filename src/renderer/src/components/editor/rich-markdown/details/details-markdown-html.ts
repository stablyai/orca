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
  for (const tag of maskDetailsBodyCodeTags(body).matchAll(PARAGRAPH_OR_BREAK_TAG)) {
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

// Titles are parsed apart from their body, so a code span must not cross a title's end.
function maskDetailsCodeTags(source: string, inlineOnly = false): string {
  const masked = maskMarkdownCodeTags(source, inlineOnly)
  if (masked === source) {
    return masked
  }

  const titles = /<details\b[^>]*>\s*<summary\b[^>]*>/gi
  let result = ''
  let start = 0
  while (titles.test(masked)) {
    const titleStart = titles.lastIndex
    const close = indexOfAsciiIgnoreCase(source, '</summary>', titleStart)
    if (close === -1) {
      break
    }
    titles.lastIndex = close + '</summary>'.length
    if (masked[close] !== '<') {
      result += maskMarkdownCodeTags(source.slice(start, titleStart), inlineOnly)
      result += maskMarkdownCodeTags(source.slice(titleStart, titles.lastIndex), true)
      start = titles.lastIndex
    }
  }
  return start === 0 ? masked : result + maskMarkdownCodeTags(source.slice(start), inlineOnly)
}

// Each nested section is parsed apart from the text around it, so a code span must not cross its end.
function maskDetailsBodyCodeTags(body: string): string {
  const masked = maskMarkdownCodeTags(body)
  const summaryClose = /<\/summary>/gi
  if (masked.match(summaryClose)?.length === body.match(summaryClose)?.length) {
    return masked
  }

  const fenceRanges = getMarkdownFenceRanges(body)
  const openings = /<details\b[^>]*>/gi
  let isInlineCodeTag = createInlineCodeTagCheck(body, 0, maskMarkdownCodeTags)
  let result = ''
  let copied = 0
  for (let opening = openings.exec(body); opening; opening = openings.exec(body)) {
    if (isInsideMarkdownFenceRange(opening.index, fenceRanges) || isInlineCodeTag(opening.index)) {
      continue
    }
    const section = matchDetailsHtmlBlock(body, opening.index, fenceRanges)
    const summary = section && extractDetailsSummaryHtml(section.inner)
    if (!section || !summary) {
      continue
    }
    const innerStart = opening.index + opening[0].length
    const bodyStart = innerStart + summary.rawLength
    const bodyEnd = innerStart + section.inner.length
    result += maskMarkdownCodeTags(body.slice(copied, opening.index)) + opening[0]
    result += maskMarkdownCodeTags(body.slice(innerStart, bodyStart), true)
    result += maskDetailsBodyCodeTags(body.slice(bodyStart, bodyEnd))
    copied = bodyEnd
    openings.lastIndex = opening.index + section.raw.length
    isInlineCodeTag = createInlineCodeTagCheck(body, openings.lastIndex, maskMarkdownCodeTags)
  }
  return result + maskMarkdownCodeTags(body.slice(copied))
}

// The tokenizer passes the remaining document for every toggle. Grow the masked
// prefix geometrically so we keep Markdown context without scanning every suffix.
function createInlineCodeTagCheck(
  content: string,
  start: number,
  maskCodeTags: typeof maskMarkdownCodeTags
): (index: number) => boolean {
  let end = start
  let masked = ''
  return (index) => {
    if (index >= end) {
      end = findMarkdownLineEnd(content, Math.max(index, start + 2 * (end - start)))
      // The next line can mark the current one as a table header.
      const lookahead = findMarkdownLineEnd(content, skipMarkdownLineBreak(content, end))
      masked = maskCodeTags(content.slice(start, lookahead), true)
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

  const fenceRanges = precomputedFenceRanges ?? getMarkdownFenceRanges(content)
  const scan = (maskCodeTags: typeof maskMarkdownCodeTags): DetailsHtmlScan =>
    scanDetailsHtmlBlock(content, start, openingMatch[0], fenceRanges, maskCodeTags)
  const { block, hidClosingTag } = scan(maskMarkdownCodeTags)
  return block ?? (hidClosingTag ? scan(maskDetailsCodeTags).block : null)
}

type DetailsHtmlScan = { block: DetailsHtmlBlock | null; hidClosingTag: boolean }

function scanDetailsHtmlBlock(
  content: string,
  start: number,
  openingTag: string,
  fenceRanges: MarkdownFenceRanges,
  maskCodeTags: typeof maskMarkdownCodeTags
): DetailsHtmlScan {
  const detailsTagPattern = /<\/?details\b[^>]*>/gi
  detailsTagPattern.lastIndex = start
  const isInlineCodeTag = createInlineCodeTagCheck(content, start, maskCodeTags)
  let depth = 0
  let canBeEditable = true
  let hidClosingTag = false

  for (;;) {
    const tagMatch = detailsTagPattern.exec(content)
    if (!tagMatch) {
      return { block: null, hidClosingTag }
    }

    const tag = tagMatch[0]
    const isClosingTag = /^<\/details\b/i.test(tag)
    if (tagMatch.index !== start) {
      if (isInsideMarkdownFenceRange(tagMatch.index, fenceRanges)) {
        continue
      }
      if (canBeEditable && isInlineCodeTag(tagMatch.index)) {
        hidClosingTag ||= isClosingTag
        continue
      }
    }

    if (isClosingTag) {
      depth -= 1
      if (depth === 0) {
        const closingEnd = tagMatch.index + tag.length
        const block = {
          raw: content.slice(start, closingEnd),
          openingAttributes: openingTag.replace(/^<details\b/i, '').replace(/>$/u, ''),
          inner: content.slice(start + openingTag.length, tagMatch.index)
        }
        return { block, hidClosingTag }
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
  const bodyHtml = stripEditableNestedDetails(
    block.inner.slice(summary.rawLength),
    maskedRaw?.slice(bodyStart, bodyStart + block.inner.length - summary.rawLength) ?? null,
    nestingLevel
  )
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
  const maskedRaw = maskMarkdownCodeTags(block.raw)
  if (maskedRaw !== block.raw && hasOnlyEditableTags(block, maskedRaw, 1)) {
    return true
  }
  const titleAwareMaskedRaw = maskDetailsCodeTags(block.raw)
  return titleAwareMaskedRaw !== maskedRaw && hasOnlyEditableTags(block, titleAwareMaskedRaw, 1)
}
