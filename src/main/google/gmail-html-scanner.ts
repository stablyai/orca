// Linear WHATWG HTML5-faithful body scanner for closing </body>, unclosed trailing markup, and
// visible body-root attribution paragraphs.
import { decodeHtmlEntities } from '../../shared/text/html-entities'
import { ForeignTagStack, HtmlScopeStack } from './gmail-html-scope-stack'

export const FORCED_VISIBLE_ATTRIBUTION_STYLE =
  'display:block!important;visibility:visible!important;opacity:1!important'

export type HtmlBodyScanResult = {
  closingBodyIndex: number
  unclosedMarkupIndex: number
  closingTagsAtTarget: string
  hasRootAttribution: boolean
  hasStyleBlock: boolean
}

type ScannedTag = { end: number; tagName: string; hasAttributes: boolean; selfClosing: boolean }

const FORCED_VISIBLE_OPEN_P = `<p style="${FORCED_VISIBLE_ATTRIBUTION_STYLE}">`
const RAW_TEXT_TAGS = new Set(
  'iframe noembed noframes noscript style textarea title xmp'.split(' ')
)
const VOID_HTML_TAGS = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(' ')
)
const isAsciiLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
const isHtmlSpace = (c: number): boolean => c === 9 || c === 10 || c === 12 || c === 13 || c === 32
const isTagNameDelimiter = (c: number): boolean => isHtmlSpace(c) || c === 47 || c === 62
const abruptCommentLen = (html: string, i: number): number =>
  html.startsWith('<!-->', i) ? 5 : html.startsWith('<!--->', i) ? 6 : 0

const createScanState = (attributionLine?: string | null) => ({
  closingBodyIndex: -1,
  unclosedMarkupIndex: -1,
  hasStyleBlock: false,
  foreignStack: new ForeignTagStack(),
  scopeStack: new HtmlScopeStack(),
  templateDepth: 0,
  inHead: false,
  normalizedAttribution: attributionLine?.trim().toLowerCase() ?? '',
  hasBareRootAttribution: false,
  hasForcedVisibleRootAttribution: false,
  needsBodyCloseContainers: false
})

type ScanState = ReturnType<typeof createScanState>

function isTagPrefix(html: string, index: number, lowerTagName: string): boolean {
  const end = index + lowerTagName.length
  return (
    end < html.length &&
    isTagNameDelimiter(html.charCodeAt(end)) &&
    html.slice(index, end).toLowerCase() === lowerTagName
  )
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
      return { end: pos + 1, tagName, hasAttributes, selfClosing }
    }
    selfClosing = false
    if (isHtmlSpace(code)) {
      pos += 1
    } else if (expectAttrValue) {
      expectAttrValue = false
      if (code === 34 || code === 39) {
        const closeQuote = html.indexOf(code === 34 ? '"' : "'", pos + 1)
        pos = closeQuote === -1 ? len : closeQuote + 1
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
  return { end: -1, tagName, hasAttributes, selfClosing: false }
}

function skipSpecialMarkup(html: string, start: number, next: number, inForeign: boolean): number {
  if (next === 33 && html.startsWith('<!--', start)) {
    const abrupt = abruptCommentLen(html, start)
    if (abrupt > 0) {
      return start + abrupt
    }
    for (let pos = start + 4; pos < html.length;) {
      const dashes = html.indexOf('--', pos)
      if (dashes === -1) {
        return -1
      }
      const after = html.charCodeAt(dashes + 2)
      if (after === 62 || (after === 33 && html.charCodeAt(dashes + 3) === 62)) {
        return dashes + (after === 62 ? 3 : 4)
      }
      pos = dashes + 1
    }
    return -1
  }
  const cdata = next === 33 && inForeign && html.startsWith('<![CDATA[', start)
  const end = cdata ? html.indexOf(']]>', start + 9) : html.indexOf('>', start + 2)
  return end === -1 ? -1 : end + (cdata ? 3 : 1)
}

function skipRawTextElement(html: string, start: number, lowerTagName: string): number {
  for (let i = start; i < html.length;) {
    const next = html.indexOf('</', i)
    if (next === -1) {
      return -1
    }
    if (isTagPrefix(html, next + 2, lowerTagName)) {
      return scanTag(html, next + 2).end
    }
    i = next + 2
  }
  return -1
}

function skipScriptElement(html: string, start: number): number {
  let depth = 0
  for (let i = start; i < html.length;) {
    if (depth === 0) {
      i = html.indexOf('<', i)
      if (i === -1) {
        return -1
      }
      const abrupt = abruptCommentLen(html, i)
      if (abrupt > 0) {
        i += abrupt
      } else if (html.startsWith('<!--', i)) {
        depth = 1
        i += 4
      } else if (html.charCodeAt(i + 1) === 47 && isTagPrefix(html, i + 2, 'script')) {
        return scanTag(html, i + 2).end
      } else {
        i += 1
      }
    } else {
      const c = html.charCodeAt(i)
      if (c === 45 && html.startsWith('-->', i)) {
        depth = 0
        i += 3
      } else if (c === 60 && depth === 1 && isTagPrefix(html, i + 1, 'script')) {
        depth = 2
        i += 7
      } else if (c === 60 && html.charCodeAt(i + 1) === 47 && isTagPrefix(html, i + 2, 'script')) {
        if (depth === 1) {
          return scanTag(html, i + 2).end
        }
        depth = 1
        i += 8
      } else {
        i += 1
      }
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
    scanTag(html, nextLt + 2).end !== -1 &&
    decodeHtmlEntities(html.slice(textStart, nextLt)).trim().toLowerCase() === normalized
  )
}

const formatOpenContainersClosing = (state: ScanState): string =>
  `${state.foreignStack.closingTagsHtml()}${'</template>'.repeat(state.templateDepth)}${state.inHead ? '</head>' : ''}${state.scopeStack.closingTagsHtml()}`

function handleCloseTag(html: string, start: number, state: ScanState): number {
  const code = html.charCodeAt(start + 2)
  if (code === 62) {
    return start + 3
  }
  if (!isAsciiLetter(code)) {
    const end = html.indexOf('>', start + 2)
    return end === -1 ? -1 : end + 1
  }
  const { end, tagName } = scanTag(html, start + 2)
  if (end === -1) {
    return -1
  }
  if (state.foreignStack.isActive()) {
    state.foreignStack.close(tagName)
  } else if (tagName === 'template' && state.templateDepth > 0) {
    state.templateDepth -= 1
  } else if (state.templateDepth === 0) {
    if (tagName === 'body') {
      state.closingBodyIndex = start
      state.needsBodyCloseContainers = !state.scopeStack.isEmpty() || state.inHead
    } else if (tagName === 'head') {
      state.inHead = false
    } else if (!state.inHead) {
      state.scopeStack.close(tagName)
    }
  }
  return end
}

function handleOpenTag(html: string, start: number, state: ScanState): number {
  const { end, tagName, hasAttributes, selfClosing } = scanTag(html, start + 1)
  if (end === -1 || state.foreignStack.handleOpen(tagName, selfClosing)) {
    return end
  }
  if (tagName === 'plaintext') {
    return -1
  }
  if (tagName === 'script' || RAW_TEXT_TAGS.has(tagName)) {
    if (tagName === 'style' && state.templateDepth === 0) {
      state.hasStyleBlock = true
    }
    return tagName === 'script'
      ? skipScriptElement(html, end)
      : skipRawTextElement(html, end, tagName)
  }
  if (tagName === 'template') {
    state.templateDepth += 1
  } else if (state.templateDepth === 0) {
    if (tagName === 'head' || tagName === 'body') {
      state.inHead = tagName === 'head'
    } else if (!state.inHead && tagName === 'p') {
      state.scopeStack.push('p')
      if (state.normalizedAttribution && state.scopeStack.isRootOnly('p')) {
        const forced =
          hasAttributes && html.slice(start, end).toLowerCase() === FORCED_VISIBLE_OPEN_P
        const wantBare = !hasAttributes && !state.hasBareRootAttribution
        const wantForced = forced && !state.hasForcedVisibleRootAttribution
        if (
          (wantBare || wantForced) &&
          matchesRootAttribution(html, end, state.normalizedAttribution)
        ) {
          state.hasBareRootAttribution ||= wantBare
          state.hasForcedVisibleRootAttribution ||= wantForced
        }
      }
    } else if (!state.inHead && tagName !== 'html' && !VOID_HTML_TAGS.has(tagName)) {
      state.scopeStack.push(tagName)
    }
  }
  return end
}

function scanHtmlBodyState(html: string, attributionLine?: string | null): ScanState {
  const state = createScanState(attributionLine)
  for (let i = 0; i < html.length;) {
    const lt = html.indexOf('<', i)
    if (lt === -1 || lt + 1 >= html.length) {
      break
    }
    i = lt
    const next = html.charCodeAt(i + 1)
    const end =
      next === 33 || next === 63
        ? skipSpecialMarkup(html, i, next, state.foreignStack.isActive())
        : next === 47
          ? handleCloseTag(html, i, state)
          : isAsciiLetter(next)
            ? handleOpenTag(html, i, state)
            : i + 1
    if (end === -1) {
      state.unclosedMarkupIndex = i
      break
    }
    i = end
  }
  return state
}

export function scanHtmlBodyContext(
  html: string,
  attributionLine?: string | null
): HtmlBodyScanResult {
  const state = scanHtmlBodyState(html, attributionLine)
  const closingTagsAtTarget =
    state.closingBodyIndex === -1
      ? formatOpenContainersClosing(state)
      : state.needsBodyCloseContainers
        ? formatOpenContainersClosing(
            scanHtmlBodyState(html.slice(0, state.closingBodyIndex), null)
          )
        : ''
  return {
    closingBodyIndex: state.closingBodyIndex,
    unclosedMarkupIndex: state.unclosedMarkupIndex,
    closingTagsAtTarget,
    hasRootAttribution: state.hasStyleBlock
      ? state.hasForcedVisibleRootAttribution
      : state.hasBareRootAttribution || state.hasForcedVisibleRootAttribution,
    hasStyleBlock: state.hasStyleBlock
  }
}
