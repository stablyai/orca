import { defaultSchema } from 'rehype-sanitize'
import { BoundedMap } from '#shared/collections/bounded-map'
import { ownRetainedString } from '#shared/text/own-retained-string'
import {
  getRichMarkdownPassthroughOutput,
  getRichMarkdownRoundTripOutput,
  hasRichMarkdownReferenceDefinition,
  preservesEmbeddedHtml
} from './markdown-round-trip'
import { hasMarkdownReferenceDefinitionLines } from '../source-scanning/markdown-reference-link-normalization'
import { HTML_BLOCK_TAG } from '#shared/markdown/markdown-code-span-scanner'
import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { replaceInlineCodeSpans } from '#shared/markdown/markdown-inline-code-spans'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import {
  canRenderMarkdownAtSize,
  exceedsMarkdownRenderOverrideSizeLimit,
  FULL_ROUND_TRIP_MAX_CODE_UNITS
} from './markdown-rich-size-limit'
import { translate } from '@/i18n/i18n'
import { encodeLoadedMarkdownForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'

const roundTripCache = new BoundedMap<string, boolean>({ maxEntries: 20 })

type MarkdownRichModeUnsupportedReason = 'html-or-jsx' | 'reference-links' | 'footnotes' | 'other'

type UnsupportedMatch = {
  reason: MarkdownRichModeUnsupportedReason
  message: string
  pattern: RegExp
}

export type MarkdownRichModeEligibility = {
  exceedsSizeLimit: boolean
  unsupportedMessage: string | null
}

/** Cache this pure document decision only; localized messages must be resolved per read. */
export type MarkdownRichModeEligibilityDecision = {
  exceedsSizeLimit: boolean
  unsupportedReason: MarkdownRichModeUnsupportedReason | null
}

export const KNOWN_MARKDOWN_HTML_TAG_NAMES = new Set(defaultSchema.tagNames ?? [])

const UNSUPPORTED_PATTERNS: UnsupportedMatch[] = [
  {
    reason: 'html-or-jsx',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.57128b73e1',
        'Editable only in code mode because this file contains HTML, JSX, or MDX.'
      )
    },
    // Fall back when placeholder-protected HTML still fails round-trip to avoid silently corrupting source.
    pattern: /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>/
  },
  {
    reason: 'footnotes',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.7a8ce7c7da',
        'Editable only in code mode because this file contains footnotes.'
      )
    },
    pattern: /^ {0,3}\[\^[^\]]+\]:\s+/m
  },
  {
    reason: 'reference-links',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.2fd2b44073',
        'Editable only in code mode because this file contains reference-style links.'
      )
    },
    // Why: `[label]: ` also opens prose, so the rich parser confirms it.
    // The empty label is a stripped code label with its URL on the next line; the encoder check finds one-line definitions.
    pattern:
      /^ {0,3}\[(?:[^\]]+\]:\s+\S+|\]:[ \t]*\r?\n[ \t]*(?:<[^>\n]+>|\S+)(?:[ \t]+["'(].*["')])?[ \t]*$)/m
  }
]

/** Resolve through the getter so messages follow the active UI language. */
export function resolveMarkdownRichModeUnsupportedMessage(
  reason: MarkdownRichModeUnsupportedReason | null
): string | null {
  if (reason === null) {
    return null
  }
  return UNSUPPORTED_PATTERNS.find((matcher) => matcher.reason === reason)?.message ?? null
}

export function getMarkdownRichModeUnsupportedReason(
  content: string,
  options: { frontMatter?: boolean } = {}
): MarkdownRichModeUnsupportedReason | null {
  // Front matter is displayed separately as read-only; only its body enters rich editing.
  // Text with no front matter (a GitHub description) sends a leading `---` block into rich editing too.
  const fm = options.frontMatter === false ? null : extractFrontMatter(content)
  const body = fm ? fm.body : content

  const contentWithoutCode = stripMarkdownCode(body)

  // Only documents containing embedded HTML need a preservation proof.
  const htmlMatcher = UNSUPPORTED_PATTERNS.find((m) => m.reason === 'html-or-jsx')
  const hasHtml = htmlMatcher && hasHtmlOrJsx(contentWithoutCode, htmlMatcher.pattern)
  // Why: footnote and reference definitions both need `]:`; this literal scan skips their
  // indent-tolerant line patterns, which V8 cannot prefilter, on ordinary documents.
  // It reads the body because a definition's label can hold a backtick that pairs past its `]:`.
  const mayHaveDefinition = body.includes(']:')

  for (const matcher of UNSUPPORTED_PATTERNS) {
    if (matcher.reason === 'html-or-jsx') {
      continue
    }
    if (!mayHaveDefinition) {
      continue
    }
    // Why: the encoder also removes definitions with no space after the colon, so ask it too.
    const isCandidate =
      matcher.pattern.test(contentWithoutCode) ||
      (matcher.reason === 'reference-links' && hasMarkdownReferenceDefinitionLines(body))
    if (!isCandidate) {
      continue
    }
    if (
      matcher.reason === 'reference-links' &&
      body.length <= FULL_ROUND_TRIP_MAX_CODE_UNITS &&
      !hasRichMarkdownReferenceDefinition(body)
    ) {
      continue
    }
    return matcher.reason
  }

  if (!hasHtml) {
    return null
  }
  if (body.length > FULL_ROUND_TRIP_MAX_CODE_UNITS) {
    const output = getLargeMarkdownRoundTripOutput(body, htmlMatcher!.pattern)
    return output && preservesEmbeddedHtml(contentWithoutCode, stripInlineCodeByLine(output))
      ? null
      : htmlMatcher!.reason
  }

  // The proof is all we need on a revisit. Keep the serialized document temporary.
  let preserved = roundTripCache.peek(body)
  if (preserved === undefined) {
    const output = getRichMarkdownRoundTripOutput(body)
    preserved = !!output && preservesEmbeddedHtml(contentWithoutCode, stripInlineCodeByLine(output))
    roundTripCache.set(fm ? ownRetainedString(body) : body, preserved)
  }
  return preserved ? null : htmlMatcher!.reason
}

function getLargeMarkdownRoundTripOutput(body: string, htmlPattern: RegExp): string | null {
  try {
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeLoadedMarkdownForRichEditor(body, codec, {
      htmlSuperscriptLinks: true
    })
    // Remaining HTML needs DOM parsing; keep large editable toggles on the bounded fallback.
    if (hasHtmlOrJsx(stripMarkdownCode(encoded), htmlPattern)) {
      return null
    }
    return getRichMarkdownPassthroughOutput(encoded, codec)
  } catch {
    return null
  }
}

export function getMarkdownRichModeEligibilityDecision({
  content,
  sizeOverridden
}: {
  content: string
  sizeOverridden: boolean
}): MarkdownRichModeEligibilityDecision {
  // Past the hard cap neither mode renders rich, so the unsupported-syntax scan is moot.
  if (exceedsMarkdownRenderOverrideSizeLimit(content)) {
    return { exceedsSizeLimit: true, unsupportedReason: null }
  }
  return {
    exceedsSizeLimit: !canRenderMarkdownAtSize(content, sizeOverridden),
    unsupportedReason: getMarkdownRichModeUnsupportedReason(content)
  }
}

function hasHtmlOrJsx(content: string, pattern: RegExp): boolean {
  // A missing closer after the first opener rules out every later opener.
  const commentStart = content.indexOf('<!--')
  if (commentStart !== -1 && content.includes('-->', commentStart + 4)) {
    return true
  }
  for (const match of content.matchAll(new RegExp(pattern, 'g'))) {
    if (isHtmlOrJsxFragment(match[0])) {
      return true
    }
  }
  return false
}

function isHtmlOrJsxFragment(fragment: string): boolean {
  if (fragment.startsWith('</')) {
    return true
  }

  const tagMatch = fragment.match(/^<([A-Za-z][\w.:-]*)/)
  const tagName = tagMatch?.[1]
  if (!tagName) {
    return false
  }

  const suffix = fragment.slice(tagName.length + 1, -1)
  return suffix.length > 0 || KNOWN_MARKDOWN_HTML_TAG_NAMES.has(tagName.toLowerCase())
}

type ListContainer = {
  column: number
  delimiter: number
}

const LIST_MARKER_AT = /(?:[-*+]|\d{1,9}[.)])(?=[ \t]|\r?\n|$)/y
const ORDERED_START_ONE = /^0*1[.)]$/
const THEMATIC_BREAK_AT = /(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})(?=\r?\n|$)/y
const SETEXT_UNDERLINE_AT = /(?:=+|-+)[ \t]*(?=\r?\n|$)/y
const NON_LIST_BLOCK_AT = new RegExp(
  [
    '#{1,6}(?:[ \\t]|(?=\\r?\\n|$))',
    '<!--',
    '<\\?',
    '<!\\[CDATA\\[',
    '<![A-Za-z]',
    `<\\/?(?:${HTML_BLOCK_TAG}|script|pre|style|textarea)(?:[ \\t/>]|(?=\\r?\\n|$))`
  ].join('|'),
  'iy'
)

function testAt(pattern: RegExp, content: string, pos: number): boolean {
  pattern.lastIndex = pos
  return pattern.test(content)
}

function scanIndent(
  content: string,
  start: number,
  end: number,
  startColumn = 0
): { pos: number; column: number } {
  let pos = start
  let column = startColumn
  while (pos < end) {
    const code = content.charCodeAt(pos)
    if (code !== 32 && code !== 9) {
      break
    }
    column += code === 9 ? 4 - (column % 4) : 1
    pos += 1
  }
  return { pos, column }
}

/** Tracks top-level and list-contained fenced code blocks in one linear pass. */
function createListAwareFenceStripper(): (
  content: string,
  lineStart: number,
  lineEnd: number
) => boolean {
  let tracker = createMarkdownFenceTracker()
  const listStack: ListContainer[] = []
  let activeFenceContainer = 0
  let inParagraph = false
  let topListItemEmpty = false

  return (content, lineStart, lineEnd) => {
    const { pos: firstPos, column: firstColumn } = scanIndent(content, lineStart, lineEnd)
    const isBlank = firstPos === lineEnd

    if (tracker.insideFence) {
      if (isBlank) {
        return true
      }
      if (firstColumn >= activeFenceContainer) {
        const firstChar = content.charCodeAt(firstPos)
        if (
          firstColumn - activeFenceContainer <= 3 &&
          (firstChar === 96 || firstChar === 126) &&
          tracker.consumeRange(content, firstPos, lineEnd)
        ) {
          activeFenceContainer = 0
          inParagraph = false
        }
        return true
      }
      // A non-blank line shallower than the owning list item ends both the item and its fence.
      tracker = createMarkdownFenceTracker()
      activeFenceContainer = 0
      inParagraph = false
    }

    if (isBlank) {
      inParagraph = false
      if (topListItemEmpty && listStack.length > 0) {
        listStack.pop()
        topListItemEmpty = false
      }
      return false
    }

    let kept = listStack.length
    while (kept > 0 && firstColumn < listStack[kept - 1].column) {
      kept -= 1
    }
    let base = kept > 0 ? listStack[kept - 1].column : 0

    if (firstColumn - base >= 4) {
      if (!inParagraph) {
        listStack.length = kept
        topListItemEmpty = false
      }
      return false
    }

    const lastPopped = kept < listStack.length ? listStack[kept] : undefined
    let pos = firstPos
    let col = firstColumn
    let matchedList = false

    while (pos < lineEnd && col - base < 4) {
      const ch = content.charCodeAt(pos)
      if (
        (ch !== 45 && ch !== 42 && ch !== 43 && (ch < 48 || ch > 57)) ||
        ((ch === 45 || ch === 42) && testAt(THEMATIC_BREAK_AT, content, pos)) ||
        (!matchedList &&
          inParagraph &&
          kept === listStack.length &&
          ch === 45 &&
          testAt(SETEXT_UNDERLINE_AT, content, pos))
      ) {
        break
      }
      LIST_MARKER_AT.lastIndex = pos
      const match = content.match(LIST_MARKER_AT)
      if (!match) {
        break
      }
      const marker = match[0]
      const ordered = marker.length > 1
      const delimiter = marker.charCodeAt(marker.length - 1)
      const markerEndCol = col + marker.length
      const after = scanIndent(content, pos + marker.length, lineEnd, markerEndCol)
      const isEmpty = after.pos === lineEnd
      if (!matchedList && inParagraph) {
        const continuesSameList = lastPopped !== undefined && lastPopped.delimiter === delimiter
        if (!continuesSameList && (isEmpty || (ordered && !ORDERED_START_ONE.test(marker)))) {
          break
        }
      }
      if (!matchedList) {
        listStack.length = kept
        matchedList = true
      }
      base = isEmpty || after.column - markerEndCol > 4 ? markerEndCol + 1 : after.column
      listStack.push({ column: base, delimiter })
      inParagraph = false
      topListItemEmpty = isEmpty
      pos = after.pos
      col = after.column
    }

    if (pos === lineEnd || col - base >= 4) {
      if (pos < lineEnd) {
        topListItemEmpty = false
        inParagraph = false
      }
      return false
    }

    const ch = content.charCodeAt(pos)
    if ((ch === 96 || ch === 126) && tracker.consumeRange(content, pos, lineEnd)) {
      if (!matchedList) {
        listStack.length = kept
      }
      activeFenceContainer = base
      topListItemEmpty = false
      inParagraph = false
      return true
    }

    const isInterruptingBlock =
      ch === 62 ||
      ((ch === 45 || ch === 42 || ch === 95) && testAt(THEMATIC_BREAK_AT, content, pos)) ||
      ((ch === 35 || ch === 60) && testAt(NON_LIST_BLOCK_AT, content, pos))
    const isSetext =
      !matchedList &&
      inParagraph &&
      kept === listStack.length &&
      (ch === 61 || ch === 45) &&
      testAt(SETEXT_UNDERLINE_AT, content, pos)

    if (!matchedList && (isInterruptingBlock || !inParagraph)) {
      listStack.length = kept
    }
    topListItemEmpty = false
    inParagraph = !isInterruptingBlock && !isSetext
    return false
  }
}

export function stripMarkdownCode(content: string): string {
  if (!content.includes('`') && !content.includes('~')) {
    return content
  }
  const isFencedLine = createListAwareFenceStripper()
  let sanitized = ''
  let lineStart = 0

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const index = newlineIndex === -1 ? content.length : newlineIndex
    const lineEnd = index > lineStart && content.charCodeAt(index - 1) === 13 ? index - 1 : index
    if (!isFencedLine(content, lineStart, lineEnd)) {
      const line = content.slice(lineStart, lineEnd)
      // Keep the line's own `\r\n`: the round trip keeps it inside a multi-line comment.
      sanitized += stripInlineCode(line) + content.slice(lineEnd, index + 1)
    } else if (index < content.length) {
      sanitized += '\n'
    }
    lineStart = index + 1
  }

  return sanitized
}

function stripInlineCodeByLine(text: string): string {
  if (!text.includes('`')) {
    return text
  }
  return text
    .split(/(?<=\n)/)
    .map(stripInlineCode)
    .join('')
}

function stripInlineCode(line: string): string {
  if (!line.includes('`')) {
    return line
  }
  // With only single-backtick runs this regex pairs spans exactly as CommonMark does.
  return line.includes('``')
    ? replaceInlineCodeSpans(line, () => '')
    : line.replace(/`[^`\n]*`/g, '')
}
