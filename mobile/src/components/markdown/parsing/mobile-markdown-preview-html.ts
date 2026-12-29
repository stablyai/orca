import {
  findMobileMarkdownMarkupTagEnd,
  findNextPairedMarkupOpener,
  isPairedMarkupOpener,
  replaceMobileMarkdownPairedMarkupTags,
  stripMobileMarkdownMarkupTags
} from './mobile-markdown-preview-tag-stripper'
import { headingLine, withHeadingBreaks } from './mobile-markdown-image-token'
import { decodeMarkdownEntity } from '../../../../../src/shared/text/html-entities'
import { escapeRegex } from '../../../../../src/shared/text/regex-escaping'

export const RAW_LT = '\uE000ORCA_MD_ENTITY_RAW_LT\uE000'

// Avoid repeated entity decoding: escaped README &amp;lt; must not become real tag and disappear.
const escapedHtmlEntityTokens = [
  { pattern: /&amp;nbsp;/gi, token: '\uE000ORCA_MD_ENTITY_NBSP\uE000', value: '&nbsp;' },
  { pattern: /&amp;lt;/gi, token: '\uE000ORCA_MD_ENTITY_LT\uE000', value: '&lt;' },
  { pattern: /&amp;gt;/gi, token: '\uE000ORCA_MD_ENTITY_GT\uE000', value: '&gt;' },
  { pattern: /&amp;quot;/gi, token: '\uE000ORCA_MD_ENTITY_QUOT\uE000', value: '&quot;' },
  { pattern: /&amp;#39;/gi, token: '\uE000ORCA_MD_ENTITY_APOS\uE000', value: '&#39;' },
  { pattern: /&lt;/gi, token: RAW_LT, value: '<' },
  { pattern: /&gt;/gi, token: '\uE000ORCA_MD_ENTITY_RAW_GT\uE000', value: '>' }
] as const

function protectEscapedHtmlEntities(value: string): string {
  return escapedHtmlEntityTokens.reduce(
    (next, entity) => next.replace(entity.pattern, entity.token),
    value
  )
}

function restoreEscapedHtmlEntities(value: string, keepLt: boolean): string {
  return escapedHtmlEntityTokens.reduce(
    (next, { token, value }) => (keepLt && token === RAW_LT ? next : next.replaceAll(token, value)),
    value
  )
}

// Leave ASCII markup and &nbsp; to the existing escaping and whitespace rules.
function decodeNamedCharacters(value: string): string {
  return value.replace(/&[a-z][a-z0-9]*;/gi, (entity) => {
    const decoded = decodeMarkdownEntity(entity)
    return decoded.charCodeAt(0) > 0xa0 ? decoded : entity
  })
}

function decodeHtmlEntities(value: string, preserveEscapedEntities = false): string {
  const next = preserveEscapedEntities
    ? protectEscapedHtmlEntities(value)
    : decodeNamedCharacters(value)

  return next
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
}

function stripTags(value: string): string {
  const { protectedText, codeSpans, placeholderPrefix } = protectMarkdownCode(value)
  const stripped = decodeHtmlEntities(
    stripMobileMarkdownMarkupTags(protectedText.replace(/<!--[\s\S]*?-->/g, '')),
    true
  )
    // The lookbehind keeps a long run of spaces linear.
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return restoreMarkdownCode(stripped, codeSpans, placeholderPrefix)
}

/** An attribute's decoded value in an HTML tag, quotes respected; '' when absent. */
export function attrValue(tag: string, name: string): string {
  let cursor = 1
  while (cursor < tag.length && !/[\s/>]/.test(tag[cursor] ?? '')) {
    cursor += 1
  }
  while (cursor < tag.length) {
    while (/\s/.test(tag[cursor] ?? '')) {
      cursor += 1
    }
    if (tag[cursor] === '>' || (tag[cursor] === '/' && tag[cursor + 1] === '>')) {
      return ''
    }

    const attributeStart = cursor
    while (!/[\s=/>]/.test(tag[cursor] ?? '>')) {
      cursor += 1
    }
    if (attributeStart === cursor) {
      cursor += 1
      continue
    }
    const attributeName = tag.slice(attributeStart, cursor)
    while (/\s/.test(tag[cursor] ?? '')) {
      cursor += 1
    }
    if (tag[cursor] !== '=') {
      continue
    }

    cursor += 1
    while (/\s/.test(tag[cursor] ?? '')) {
      cursor += 1
    }
    const quote = tag[cursor] === '"' || tag[cursor] === "'" ? tag[cursor] : ''
    if (quote) {
      cursor += 1
    }
    const valueStart = cursor
    if (quote) {
      const valueEnd = tag.indexOf(quote, cursor)
      if (valueEnd === -1) {
        return ''
      }
      cursor = valueEnd + 1
      if (attributeName.toLowerCase() === name) {
        return decodeHtmlEntities(tag.slice(valueStart, valueEnd))
      }
      continue
    }

    while (!/[\s>]/.test(tag[cursor] ?? '>')) {
      cursor += 1
    }
    if (attributeName.toLowerCase() === name) {
      return decodeHtmlEntities(tag.slice(valueStart, cursor))
    }
  }
  return ''
}

const tagAttributesSource = `(?:[^<>"']|"[^"]*"|'[^']*')*`
const imageTagPattern = new RegExp(`<img\\b${tagAttributesSource}>`, 'gi')

export type HtmlImage = {
  start: number
  end: number
  src: string
  alt: string
  width?: number
  height?: number
}

/** A pixel length (`300`, `300px`); percentages and other units stay unread. */
function pixels(value: string): number | undefined {
  const match = /^\s*(\d+)(?:px)?\s*$/i.exec(value)
  return match ? Number(match[1]) : undefined
}

/** The `<img>` tags in HTML with a source `accepts` takes (https by default), where they sit, and their authored width. */
export function htmlImages(
  html: string,
  accepts: (src: string) => boolean = (src) => /^https:\/\//i.test(src)
): HtmlImage[] {
  return [...html.matchAll(imageTagPattern)].flatMap((match) => {
    const src = attrValue(match[0], 'src')
    const width = pixels(attrValue(match[0], 'width'))
    const height = pixels(attrValue(match[0], 'height'))
    return accepts(src)
      ? [
          {
            start: match.index,
            end: match.index + match[0].length,
            src,
            alt: attrValue(match[0], 'alt'),
            ...(width ? { width } : {}),
            ...(height ? { height } : {})
          }
        ]
      : []
  })
}

// Whitespace lets the existing trim remove empty anchors and icons as before.
export const LINK_LINE = '\t \t\t \t \t'

function normalizeAnchorTags(value: string, marked: boolean): string {
  const mark = marked && value.includes(LINK_LINE) ? LINK_LINE : ''
  // ASCII only: toLowerCase turns İ into two code units, and these offsets also index `value`.
  const lowerValue = value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  let output = ''
  let copyCursor = 0
  let searchCursor = 0
  let closingStart = -1
  let linkLine = false

  while (searchCursor < value.length) {
    const start = findNextPairedMarkupOpener(value, lowerValue, 'a', searchCursor)
    if (start < 0) {
      break
    }
    const end = findMobileMarkdownMarkupTagEnd(value, start + 2)
    if (end === -2) {
      break
    }
    const anchor = end > 0 && isPairedMarkupOpener(value, start + 2, end)
    const href = anchor && attrValue(value.slice(start, end + 1), 'href')
    if (!href) {
      searchCursor = end < 0 ? start + 2 : end + 1
      continue
    }

    if (closingStart < end + 1) {
      closingStart = lowerValue.indexOf('</a>', end + 1)
    }
    if (closingStart < 0) {
      break
    }
    const nestedStart = findNextPairedMarkupOpener(value, lowerValue, 'a', end + 1)
    if (nestedStart >= 0 && nestedStart < closingStart) {
      searchCursor = nestedStart
      continue
    }

    const body = value.slice(end + 1, closingStart)
    const before = value.slice(copyCursor, start)
    const prefix = mark && body.includes(mark + mark) ? before.replaceAll(mark, '') : before
    const marker = mark ? prefix.lastIndexOf(LINK_LINE) : -1
    if (mark && (marker !== -1 || prefix.includes('\n'))) {
      linkLine = marker > prefix.lastIndexOf('\n') && !prefix.endsWith(LINK_LINE, marker)
    }
    let text = stripTags(body)
    if (linkLine && !/^#{1,6} /m.test(text)) {
      // CR was normalized on input. Keep label breaks out of the block parser's line count.
      text = text.replaceAll('\n', '\r')
    }
    output += prefix + (text ? `[${mark}${text}](${href})` : '')
    copyCursor = closingStart + 4
    searchCursor = copyCursor
  }

  return output + value.slice(copyCursor)
}

function normalizeInlineHtml(value: string, marked: boolean): string {
  const imagesNormalized = value
    .replace(/<br\s*\/?>/gi, '\n')
    // An image without alt text is decoration (badges, icons): it draws no word.
    .replace(imageTagPattern, (tag) => attrValue(tag, 'alt'))

  let next = normalizeAnchorTags(imagesNormalized, marked)
  next = replaceMobileMarkdownPairedMarkupTags(next, ['strong', 'b'], (_name, inner) => {
    const text = stripTags(inner)
    return text ? `**${text}**` : ''
  })
  next = replaceMobileMarkdownPairedMarkupTags(next, ['em', 'i'], (_name, inner) => {
    const text = stripTags(inner)
    return text ? `*${text}*` : ''
  })
  next = replaceMobileMarkdownPairedMarkupTags(next, ['code', 'kbd'], (_name, inner) => {
    const text = stripTags(inner)
    return text ? `\`${text}\`` : ''
  })
  return next
}

// Why: Markdown code is literal source, so it must bypass the HTML strip pass.
export const INLINE_CODE = /`[^`\n]+`/g
const CODE_PLACEHOLDER_PREFIX_BASE = '\uE000ORCA_MD_CODE_'
const CODE_PLACEHOLDER_SUFFIX = '\uE000'

function codePlaceholderPrefix(content: string): string {
  let suffixLength = 0
  let cursor = 0
  while ((cursor = content.indexOf(CODE_PLACEHOLDER_PREFIX_BASE, cursor)) !== -1) {
    cursor += CODE_PLACEHOLDER_PREFIX_BASE.length
    const suffixStart = cursor
    while (content[cursor] === '_') {
      cursor += 1
    }
    // One extra underscore keeps the prefix longer than every authored run.
    suffixLength = Math.max(suffixLength, cursor - suffixStart + 1)
  }
  return CODE_PLACEHOLDER_PREFIX_BASE + '_'.repeat(suffixLength)
}

function protectMarkdownCode(content: string): {
  protectedText: string
  codeSpans: string[]
  placeholderPrefix: string
} {
  const placeholderPrefix = codePlaceholderPrefix(content)
  const codeSpans: string[] = []
  const store = (match: string): string => {
    const token = `${placeholderPrefix}${codeSpans.length}${CODE_PLACEHOLDER_SUFFIX}`
    codeSpans.push(match)
    return token
  }

  const lines = content.split('\n')
  const protectedLines: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (/^```[A-Za-z0-9_-]*\s*$/.test(line)) {
      const start = index
      index += 1
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? '')) {
        index += 1
      }
      if (index < lines.length) {
        index += 1
      }
      protectedLines.push(store(lines.slice(start, index).join('\n')))
      continue
    }

    protectedLines.push(line.replace(INLINE_CODE, store))
    index += 1
  }

  return { protectedText: protectedLines.join('\n'), codeSpans, placeholderPrefix }
}

function restoreMarkdownCode(
  value: string,
  codeSpans: string[],
  placeholderPrefix: string
): string {
  const placeholderPattern = new RegExp(
    `${escapeRegex(placeholderPrefix)}(\\d+)${escapeRegex(CODE_PLACEHOLDER_SUFFIX)}`,
    'g'
  )
  return value.replace(placeholderPattern, (_token, index) => codeSpans[Number(index)] ?? _token)
}

export function normalizeMobileMarkdownPreviewHtml(content: string, mark?: (s: string) => string) {
  const html = content.replace(/\r\n?/g, '\n')
  const { protectedText, codeSpans, placeholderPrefix } = protectMarkdownCode(html)
  // Decode once before nested tags are stripped, so &amp;eacute; stays literal.
  const decoded = decodeNamedCharacters(protectedText)

  // Normalize README HTML headers/badges for readable Preview; Source keeps exact bytes.
  let next = replaceMobileMarkdownPairedMarkupTags(
    mark ? mark(decoded) : decoded,
    ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    (name, inner) => {
      const text = stripTags(normalizeInlineHtml(headingLine(inner), !!mark))
      return text ? `\n${'#'.repeat(Number(name.slice(1)))} ${text}\n` : '\n'
    }
  )
  next = replaceMobileMarkdownPairedMarkupTags(next, ['p'], (_name, inner) => {
    const text = stripTags(normalizeInlineHtml(inner, !!mark))
    return text ? `\n${text}\n` : '\n'
  })
  next = replaceMobileMarkdownPairedMarkupTags(next, ['sub'], (_name, inner) =>
    stripTags(normalizeInlineHtml(inner, !!mark))
  )
  next = stripTags(normalizeInlineHtml(next, !!mark))

  next = withHeadingBreaks(restoreEscapedHtmlEntities(next, !!mark))
  return restoreMarkdownCode(next, codeSpans, placeholderPrefix)
}
