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

export function stripMarkdownCode(content: string): string {
  if (!content.includes('`') && !content.includes('~')) {
    return content
  }
  const consumeFenceLine = createCodeLineScanner()
  let sanitized = ''
  let lineStart = 0

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const index = newlineIndex === -1 ? content.length : newlineIndex
    const lineEnd = index > lineStart && content.charCodeAt(index - 1) === 13 ? index - 1 : index
    if (!consumeFenceLine(content, lineStart, lineEnd)) {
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

const LIST_MARKER = /(?:[-+*]|(\d{1,9})[.)])(?![^ \t\r\n])/y
const THEMATIC_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/

// Comments and these elements may contain blank lines; other HTML blocks end at one.
const HTML_BLOCK = /<(?:(!--)|(script|pre|style|textarea)\b|[a-z!?/])/iy

// Tabs advance to the next multiple of four columns.
function skipIndent(content: string, start: number, end: number, column: number) {
  let offset = start
  for (; offset < end && (content[offset] === ' ' || content[offset] === '\t'); offset += 1) {
    column += content[offset] === '\t' ? 4 - (column % 4) : 1
  }
  return { offset, column }
}

// Inside list items the editor parser expands tabs, so they may follow a closing fence.
function trimLineEnd(content: string, start: number, end: number): number {
  while (end > start && (content[end - 1] === ' ' || content[end - 1] === '\t')) {
    end -= 1
  }
  return end
}

/**
 * Reports fence lines and fenced code, including fences indented under list items.
 * Where the open items are uncertain it forgets them, because taking real HTML for code skips the check.
 */
function createCodeLineScanner(): (content: string, start: number, end: number) => boolean {
  let tracker = createMarkdownFenceTracker()
  // Content columns of the open list items, outermost first.
  const items: number[] = []
  // Set while inside a fence that only its list item's indentation makes valid.
  let fenceColumn: number | null = null
  let afterBlank = true
  // What ends the open HTML block, whose lines cannot start list items.
  let htmlEnd: RegExp | null = null

  return (content, start, end) => {
    const indent = skipIndent(content, start, end, 0)
    const blank = indent.offset === end
    const followsBlank = afterBlank
    afterBlank = blank
    if (fenceColumn !== null) {
      if (blank || indent.column >= fenceColumn) {
        if (indent.column - fenceColumn <= 3) {
          tracker.consumeRange(content, indent.offset, trimLineEnd(content, indent.offset, end))
          fenceColumn = tracker.insideFence ? fenceColumn : null
        }
        return true
      }
      // Leaving the list item also ends its unclosed fence.
      tracker = createMarkdownFenceTracker()
      fenceColumn = null
    }
    if (tracker.insideFence) {
      tracker.consumeRange(content, start, end)
      return true
    }
    if (htmlEnd) {
      htmlEnd = htmlEnd.test(content.slice(start, end)) ? null : htmlEnd
      return tracker.consumeRange(content, start, end)
    }
    if (blank) {
      return false
    }
    if (indent.column < (items.at(-1) ?? 0)) {
      LIST_MARKER.lastIndex = indent.offset
      if (followsBlank || LIST_MARKER.test(content)) {
        while (items.length > 0 && indent.column < items.at(-1)!) {
          items.pop()
        }
      } else {
        // This line may end the item or lazily continue its paragraph.
        items.length = 0
      }
    }
    const parent = items.at(-1) ?? 0
    if (indent.column - parent <= 3) {
      openListItems(content, indent, end, followsBlank)
      if (fenceColumn !== null) {
        return true
      }
      if (indent.column > 3 && parent > 0 && tracker.consumeRange(content, indent.offset, end)) {
        fenceColumn = parent
        return true
      }
    }
    return tracker.consumeRange(content, start, end)
  }

  function openListItems(
    content: string,
    { offset, column }: { offset: number; column: number },
    end: number,
    followsBlank: boolean
  ): void {
    if (THEMATIC_BREAK.test(content.slice(offset, end))) {
      return
    }
    for (;;) {
      HTML_BLOCK.lastIndex = offset
      const html = HTML_BLOCK.exec(content)
      if (html) {
        const close = html[1] ? /-->/ : html[2] ? new RegExp(`</${html[2]}>`, 'i') : /^[ \t]*$/
        htmlEnd = close.test(content.slice(offset, end)) ? null : close
        // Until the block ends, its lines cannot show which items are still open.
        items.length = htmlEnd ? 0 : items.length
        return
      }
      LIST_MARKER.lastIndex = offset
      const marker = LIST_MARKER.exec(content)
      // Only a list starting at 1 may interrupt a paragraph.
      if (!marker || (marker[1] && marker[1] !== '1' && !followsBlank && items.length === 0)) {
        return
      }
      const markerEnd = column + marker[0].length
      const text = skipIndent(content, offset + marker[0].length, end, markerEnd)
      const gap = content.slice(offset + marker[0].length, text.offset)
      const uncertainTab = gap.includes('\t') && (column % 4 !== 0 || (items.at(-1) ?? 0) % 4 !== 0)
      if (text.offset >= end || uncertainTab) {
        // An empty item's extent depends on the next line, and the editor parser counts tab
        // stops from the parent item's content column.
        items.length = 0
        return
      }
      const isIndentedCode = text.column - markerEnd > 4
      items.push(isIndentedCode ? markerEnd + 1 : text.column)
      if (isIndentedCode) {
        return
      }
      if (tracker.consumeRange(content, text.offset, end)) {
        fenceColumn = text.column
        return
      }
      offset = text.offset
      column = text.column
    }
  }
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
