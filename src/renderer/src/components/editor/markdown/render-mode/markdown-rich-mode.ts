import { defaultSchema } from 'rehype-sanitize'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { ownRetainedString } from '../../../../../../shared/text/own-retained-string'
import {
  getRichMarkdownPassthroughOutput,
  getRichMarkdownRoundTripOutput,
  hasRichMarkdownReferenceDefinition,
  preservesEmbeddedHtml
} from './markdown-round-trip'
import { hasMarkdownReferenceDefinitionLines } from '../source-scanning/markdown-reference-link-normalization'
import { createMarkdownFenceTracker } from '../../../../../../shared/markdown/markdown-fence-scanner'
import { replaceInlineCodeSpans } from '../../../../../../shared/markdown/markdown-inline-code-spans'
import { extractFrontMatter } from '../../../../../../shared/markdown/markdown-front-matter'
import {
  hasMarkdownDefinitionLine,
  type MarkdownDefinitionKind
} from '../source-scanning/markdown-definition-line-scan'
import {
  canRenderMarkdownAtSize,
  exceedsMarkdownRenderOverrideSizeLimit
} from './markdown-rich-size-limit'
import { translate } from '@/i18n/i18n'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'

// Why: eligibility re-runs on every edit, so this caps full-document parser cost.
const FULL_ROUND_TRIP_MAX_CODE_UNITS = 50_000
const roundTripCache = new BoundedMap<string, boolean>({ maxEntries: 20 })

export type MarkdownRichModeUnsupportedReason =
  | 'html-or-jsx'
  | 'reference-links'
  | 'footnotes'
  | 'other'

type UnsupportedMatch = {
  reason: MarkdownRichModeUnsupportedReason
  message: string
  definitionKind?: MarkdownDefinitionKind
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

const KNOWN_MARKDOWN_HTML_TAG_NAMES = new Set(defaultSchema.tagNames ?? [])

// Fall back when placeholder-protected HTML still fails round-trip to avoid silently corrupting source.
const HTML_OR_JSX_PATTERN = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>/

// Stripping code empties a code label; its URL may sit on the next line, which the encoder check misses.
const STRIPPED_CODE_LABEL_DEFINITION =
  /^ {0,3}\[\]:[ \t]*\r?\n[ \t]*(?:<[^>\n]+>|\S+)(?:[ \t]+["'(].*["')])?[ \t]*$/m

const UNSUPPORTED_PATTERNS: UnsupportedMatch[] = [
  {
    reason: 'html-or-jsx',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.57128b73e1',
        'Editable only in code mode because this file contains HTML, JSX, or MDX.'
      )
    }
  },
  {
    reason: 'footnotes',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.7a8ce7c7da',
        'Editable only in code mode because this file contains footnotes.'
      )
    },
    definitionKind: 'footnote'
  },
  {
    reason: 'reference-links',
    get message() {
      return translate(
        'auto.components.editor.markdown.rich.mode.2fd2b44073',
        'Editable only in code mode because this file contains reference-style links.'
      )
    },
    // Why: `[label]: ` also opens prose, so the rich parser confirms a real definition.
    definitionKind: 'reference'
  }
]

export function getMarkdownRichModeUnsupportedMessage(content: string): string | null {
  return resolveMarkdownRichModeUnsupportedMessage(getMarkdownRichModeUnsupportedReason(content))
}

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
  const hasHtml = hasHtmlOrJsx(contentWithoutCode, HTML_OR_JSX_PATTERN)
  // Why: every footnote or reference definition holds `]:`, so ordinary documents skip the line scan.
  const mayHaveDefinition = contentWithoutCode.includes(']:')
  const parserConfirms = body.length <= FULL_ROUND_TRIP_MAX_CODE_UNITS

  for (const matcher of UNSUPPORTED_PATTERNS) {
    if (!matcher.definitionKind || !mayHaveDefinition) {
      continue
    }
    // Why: the encoder also removes definitions with no space after the colon, so ask it too.
    const isCandidate =
      hasMarkdownDefinitionLine(contentWithoutCode, matcher.definitionKind, !parserConfirms) ||
      (matcher.reason === 'reference-links' &&
        (STRIPPED_CODE_LABEL_DEFINITION.test(contentWithoutCode) ||
          hasMarkdownReferenceDefinitionLines(body)))
    if (!isCandidate) {
      continue
    }
    if (
      matcher.reason === 'reference-links' &&
      parserConfirms &&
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
    const output = getLargeMarkdownRoundTripOutput(body, HTML_OR_JSX_PATTERN)
    return output && preservesEmbeddedHtml(contentWithoutCode, stripInlineCodeByLine(output))
      ? null
      : 'html-or-jsx'
  }

  // The proof is all we need on a revisit. Keep the serialized document temporary.
  let preserved = roundTripCache.peek(body)
  if (preserved === undefined) {
    const output = getRichMarkdownRoundTripOutput(body)
    preserved = !!output && preservesEmbeddedHtml(contentWithoutCode, stripInlineCodeByLine(output))
    roundTripCache.set(fm ? ownRetainedString(body) : body, preserved)
  }
  return preserved ? null : 'html-or-jsx'
}

function getLargeMarkdownRoundTripOutput(body: string, htmlPattern: RegExp): string | null {
  try {
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeRawMarkdownHtmlForRichEditor(body, codec, {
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

export function getMarkdownRichModeEligibility(params: {
  content: string
  sizeOverridden: boolean
}): MarkdownRichModeEligibility {
  const decision = getMarkdownRichModeEligibilityDecision(params)
  return {
    exceedsSizeLimit: decision.exceedsSizeLimit,
    unsupportedMessage: resolveMarkdownRichModeUnsupportedMessage(decision.unsupportedReason)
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

function stripMarkdownCode(content: string): string {
  if (!content.includes('`') && !content.includes('~')) {
    return content
  }
  const tracker = createMarkdownFenceTracker()
  let sanitized = ''
  let lineStart = 0

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const index = newlineIndex === -1 ? content.length : newlineIndex
    const lineEnd = index > lineStart && content.charCodeAt(index - 1) === 13 ? index - 1 : index
    const wasInside = tracker.insideFence
    const isFenceLine = tracker.consumeRange(content, lineStart, lineEnd)
    if (!wasInside && !isFenceLine) {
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
