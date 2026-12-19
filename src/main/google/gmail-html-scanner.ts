// Linear WHATWG HTML5-faithful body scanner for closing </body>, unclosed trailing markup, and
// visible body-root attribution paragraphs.
import { decodeHtmlEntities } from '../../shared/text/html-entities'

export type HtmlBodyScanResult = {
  closingBodyIndex: number
  unclosedMarkupIndex: number
  hasRootAttribution: boolean
}

type ScannedTag = {
  end: number
  tagName: string
  hasAttributes: boolean
  selfClosing: boolean
  closed: boolean
}

type ScanState = {
  result: HtmlBodyScanResult
  foreignStack: ('svg' | 'math')[]
  openTags: string[]
  templateDepth: number
  inHead: boolean
  normalizedAttribution: string
}

const RAW_TEXT_TAGS = new Set(
  'iframe noembed noframes noscript style textarea title xmp'.split(' ')
)
const VOID_HTML_TAGS = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' ')
)

const isAsciiLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const isHtmlSpace = (c: number): boolean => c === 9 || c === 10 || c === 12 || c === 13 || c === 32
const isTagNameDelimiter = (c: number): boolean => isHtmlSpace(c) || c === 47 || c === 62
const toLowerAscii = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)

function isTagPrefix(html: string, index: number, lowerTagName: string): boolean {
  const afterName = index + lowerTagName.length
  if (afterName >= html.length || !isTagNameDelimiter(html.charCodeAt(afterName))) {
    return false
  }
  for (let j = 0; j < lowerTagName.length; j += 1) {
    if (toLowerAscii(html.charCodeAt(index + j)) !== lowerTagName.charCodeAt(j)) {
      return false
    }
  }
  return true
}

function popStackTo<T extends string>(stack: T[], target: T): void {
  const index = stack.lastIndexOf(target)
  if (index !== -1) {
    stack.length = index
  }
}

function scanTag(html: string, nameStart: number): ScannedTag {
  const len = html.length
  let pos = nameStart
  while (pos < len && !isTagNameDelimiter(html.charCodeAt(pos))) {
    pos += 1
  }
  const tagName = html.slice(nameStart, pos).toLowerCase()
  let expectAttrValue = false
  let hasAttributes = false
  let selfClosing = false

  while (pos < len) {
    const code = html.charCodeAt(pos)
    if (code === 62) {
      return { end: pos + 1, tagName, hasAttributes, selfClosing, closed: true }
    }
    selfClosing = false
    if (isHtmlSpace(code)) {
      pos += 1
    } else if (expectAttrValue) {
      expectAttrValue = false
      if (code === 34 || code === 39) {
        const closeQuote = html.indexOf(code === 34 ? '"' : "'", pos + 1)
        if (closeQuote === -1) {
          break
        }
        pos = closeQuote + 1
      } else {
        while (pos < len && !isHtmlSpace(html.charCodeAt(pos)) && html.charCodeAt(pos) !== 62) {
          pos += 1
        }
      }
    } else if (code === 47 && html.charCodeAt(pos + 1) === 62) {
      selfClosing = true
      pos += 1
    } else {
      hasAttributes = true
      expectAttrValue = code === 61
      pos += 1
    }
  }
  return { end: len, tagName, hasAttributes, selfClosing: false, closed: false }
}

function skipSpecialMarkup(
  html: string,
  start: number,
  nextCode: number,
  inForeign: boolean
): number {
  if (nextCode === 33 && html.startsWith('<!--', start)) {
    if (html.startsWith('<!-->', start) || html.startsWith('<!--->', start)) {
      return start + (html.charCodeAt(start + 4) === 62 ? 5 : 6)
    }
    const standardEnd = html.indexOf('-->', start + 4)
    const bangEnd = html.indexOf('--!>', start + 4)
    if (standardEnd === -1 && bangEnd === -1) {
      return -1
    }
    return bangEnd !== -1 && (standardEnd === -1 || bangEnd < standardEnd)
      ? bangEnd + 4
      : standardEnd + 3
  }
  const isForeignCdata = nextCode === 33 && inForeign && html.startsWith('<![CDATA[', start)
  const end = isForeignCdata ? html.indexOf(']]>', start + 9) : html.indexOf('>', start + 2)
  return end === -1 ? -1 : end + (isForeignCdata ? 3 : 1)
}

function skipRawTextElement(html: string, start: number, lowerTagName: string): number {
  let i = start
  while (i < html.length) {
    const next = html.indexOf('</', i)
    if (next === -1) {
      return -1
    }
    if (isTagPrefix(html, next + 2, lowerTagName)) {
      const endTag = scanTag(html, next + 2)
      return endTag.closed ? endTag.end : -1
    }
    i = next + 2
  }
  return -1
}

function skipScriptElement(html: string, start: number): number {
  let state: 'normal' | 'escaped' | 'doubleEscaped' = 'normal'
  let i = start

  while (i < html.length) {
    if (state === 'normal') {
      const lt = html.indexOf('<', i)
      if (lt === -1) {
        return -1
      }
      i = lt
      if (html.startsWith('<!-->', i) || html.startsWith('<!--->', i)) {
        i += html.charCodeAt(i + 4) === 62 ? 5 : 6
      } else if (html.startsWith('<!--', i)) {
        state = 'escaped'
        i += 4
      } else if (html.charCodeAt(i + 1) === 47 && isTagPrefix(html, i + 2, 'script')) {
        const endTag = scanTag(html, i + 2)
        return endTag.closed ? endTag.end : -1
      } else {
        i += 1
      }
      continue
    }
    const code = html.charCodeAt(i)
    if (code === 45 && html.startsWith('-->', i)) {
      state = 'normal'
      i += 3
    } else if (code === 60 && state === 'escaped' && isTagPrefix(html, i + 1, 'script')) {
      state = 'doubleEscaped'
      i += 7
    } else if (code === 60 && html.charCodeAt(i + 1) === 47 && isTagPrefix(html, i + 2, 'script')) {
      if (state === 'escaped') {
        const endTag = scanTag(html, i + 2)
        return endTag.closed ? endTag.end : -1
      }
      state = 'escaped'
      i += 8
    } else {
      i += 1
    }
  }
  return -1
}

function matchesRootAttribution(html: string, textStart: number, normalized: string): boolean {
  const nextLt = html.indexOf('<', textStart)
  return (
    nextLt !== -1 &&
    html.charCodeAt(nextLt + 1) === 47 &&
    isTagPrefix(html, nextLt + 2, 'p') &&
    scanTag(html, nextLt + 2).closed &&
    decodeHtmlEntities(html.slice(textStart, nextLt)).trim().toLowerCase() === normalized
  )
}

function handleCloseTag(html: string, start: number, state: ScanState): number {
  const code = html.charCodeAt(start + 2)
  if (code === 62) {
    return start + 3
  }
  if (!isAsciiLetter(code)) {
    const end = html.indexOf('>', start + 2)
    return end === -1 ? -1 : end + 1
  }
  const tag = scanTag(html, start + 2)
  if (!tag.closed) {
    return -1
  }
  if (tag.tagName === 'svg' || tag.tagName === 'math') {
    popStackTo(state.foreignStack, tag.tagName)
  } else if (state.foreignStack.length === 0) {
    if (tag.tagName === 'template' && state.templateDepth > 0) {
      state.templateDepth -= 1
    } else if (state.templateDepth === 0) {
      if (tag.tagName === 'body') {
        state.result.closingBodyIndex = start
      } else if (tag.tagName === 'head') {
        state.inHead = false
      } else if (!state.inHead) {
        popStackTo(state.openTags, tag.tagName)
      }
    }
  }
  return tag.end
}

function handleOpenTag(html: string, start: number, state: ScanState): number {
  const tag = scanTag(html, start + 1)
  if (!tag.closed) {
    return -1
  }
  if (tag.tagName === 'svg' || tag.tagName === 'math') {
    if (!tag.selfClosing) {
      state.foreignStack.push(tag.tagName)
    }
    return tag.end
  }
  if (state.foreignStack.length > 0) {
    return tag.end
  }
  if (tag.tagName === 'plaintext') {
    return -1
  }
  if (tag.tagName === 'script' || RAW_TEXT_TAGS.has(tag.tagName)) {
    return tag.tagName === 'script'
      ? skipScriptElement(html, tag.end)
      : skipRawTextElement(html, tag.end, tag.tagName)
  }
  if (tag.tagName === 'template') {
    state.templateDepth += 1
  } else if (state.templateDepth === 0) {
    if (tag.tagName === 'head' || tag.tagName === 'body') {
      state.inHead = tag.tagName === 'head'
    } else if (!state.inHead && tag.tagName === 'p') {
      if (state.openTags.at(-1) === 'p') {
        state.openTags.pop()
      }
      if (
        state.normalizedAttribution &&
        !state.result.hasRootAttribution &&
        state.openTags.length === 0 &&
        !tag.hasAttributes &&
        matchesRootAttribution(html, tag.end, state.normalizedAttribution)
      ) {
        state.result.hasRootAttribution = true
      }
      state.openTags.push('p')
    } else if (!state.inHead && tag.tagName !== 'html' && !VOID_HTML_TAGS.has(tag.tagName)) {
      state.openTags.push(tag.tagName)
    }
  }
  return tag.end
}

export function scanHtmlBodyContext(
  html: string,
  attributionLine?: string | null
): HtmlBodyScanResult {
  const state: ScanState = {
    result: { closingBodyIndex: -1, unclosedMarkupIndex: -1, hasRootAttribution: false },
    foreignStack: [],
    openTags: [],
    templateDepth: 0,
    inHead: false,
    normalizedAttribution: attributionLine?.trim().toLowerCase() ?? ''
  }

  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1 || lt + 1 >= html.length) {
      break
    }
    i = lt
    const next = html.charCodeAt(i + 1)
    let end: number
    if (next === 33 || next === 63) {
      end = skipSpecialMarkup(html, i, next, state.foreignStack.length > 0)
    } else if (next === 47) {
      end = handleCloseTag(html, i, state)
    } else if (isAsciiLetter(next)) {
      end = handleOpenTag(html, i, state)
    } else {
      i += 1
      continue
    }
    if (end === -1) {
      state.result.unclosedMarkupIndex = i
      break
    }
    i = end
  }

  return state.result
}
