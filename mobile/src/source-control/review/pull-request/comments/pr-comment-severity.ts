export type PrCommentSeverity = 'critical' | 'major' | 'minor' | 'trivial'

const SEVERITY_BY_WORD: Record<string, PrCommentSeverity> = {
  critical: 'critical',
  major: 'major',
  minor: 'minor',
  trivial: 'trivial',
  nitpick: 'trivial'
}

const SEVERITY_WORDS = Object.keys(SEVERITY_BY_WORD).join('|')
const SEVERITY_INNER = `(?:[^_*\\n]{0,7}[^a-z_*\\n])?(?:${SEVERITY_WORDS})(?![a-z])[^_*\\n]{0,8}`

// No lookbehind: WebKit before Safari 16.4 cannot parse it, and the page would not load.
// Review bots (CodeRabbit and similar) open a finding with an emphasised severity, e.g. "_🟠 Major_" or "**Major**".
const SEVERITY_PATTERN = new RegExp(
  `(?:^|[^a-z0-9])(?:_|\\*\\*)(?:[^_*\\n]{0,7}[^a-z_*\\n])?(${SEVERITY_WORDS})(?![a-z])[^_*\\n]{0,8}(?:_|\\*\\*)(?![a-z0-9])`,
  'i'
)
const SEVERITY_HEAD_CHARS = 160

// CodeRabbit's picture markup alone can exceed the whole plain-text badge budget.
const PICTURE_HEAD_CHARS = 1024
const PICTURE_SEVERITY = new RegExp(`^\\*\\*(${SEVERITY_WORDS})\\*\\*`, 'i')

function pictureBadgeLine(body: string): { severity: PrCommentSeverity; end: number } | null {
  const header = /^(?:<!-- coderabbit-ai-generated:v1 -->\s*)?(\*\*<picture>[^\n]*)/.exec(
    body.slice(0, PICTURE_HEAD_CHARS)
  )
  if (!header || header[0].length === PICTURE_HEAD_CHARS) {
    return null
  }
  const labels = header[1].replace(
    /<picture>(?:<source\b[^>]*>)*<img\b[^>]*><\/picture>[ \t]*/gi,
    ''
  )
  const word = labels.match(PICTURE_SEVERITY)?.[1]
  return word && isLabelOnlyLine(labels)
    ? { severity: SEVERITY_BY_WORD[word.toLowerCase()], end: header[0].length }
    : null
}

export function prCommentSeverity(body: string): PrCommentSeverity | null {
  const badge = pictureBadgeLine(body)
  if (badge) {
    return badge.severity
  }
  const word = body.slice(0, SEVERITY_HEAD_CHARS).match(SEVERITY_PATTERN)?.[1]
  return word ? (SEVERITY_BY_WORD[word.toLowerCase()] ?? null) : null
}

// Exact single emphasis span whose inner text is a severity badge (not prose like "**majority**").
const SEVERITY_SPAN_SOURCE = `(?:_${SEVERITY_INNER}_|\\*\\*${SEVERITY_INNER}\\*\\*)`
const SEVERITY_SPAN = new RegExp(`^${SEVERITY_SPAN_SOURCE}$`, 'i')
const LEADING_SEVERITY_SPAN = new RegExp(`^${SEVERITY_SPAN_SOURCE}(?![a-z0-9])`, 'i')
const ITALIC_SPAN = /^_([^_*\n]+)_$/
const BOLD_SPAN = /^\*\*([^_*\n]+)\*\*$/
const MAX_LABEL_SPAN_CHARS = 30
const LABEL_SENTENCE_PUNCTUATION = /[.!?:]/
// What separates a bot's labels on its opening line: "_⚠️ Potential issue_ | _🟠 Major_".
const LEADING_SEPARATORS = /^[\s|·•:—-]+/
const TRAILING_SEPARATORS = /[\s|·•:—-]+$/
// Excludes dashes so "**Major** — **Title**" keeps its emphasized title instead of dropping the line.
const BADGE_BAR_SPLIT = /\s*[|·•]\s*/

function labelSpanKind(span: string): { style: '_' | '**'; text: string } | null {
  const italic = ITALIC_SPAN.exec(span)
  if (italic) {
    return { style: '_', text: italic[1] }
  }
  const bold = BOLD_SPAN.exec(span)
  if (bold) {
    return { style: '**', text: bold[1] }
  }
  return null
}

function isShortCategoryLabel(text: string): boolean {
  const trimmed = text.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_LABEL_SPAN_CHARS &&
    !LABEL_SENTENCE_PUNCTUATION.test(trimmed)
  )
}

function isLabelOnlyLine(first: string): boolean {
  const trimmed = first.trim()
  if (SEVERITY_SPAN.test(trimmed.replace(TRAILING_SEPARATORS, ''))) {
    return true
  }
  const parts = trimmed.split(BADGE_BAR_SPLIT)
  if (parts.length < 2 || parts.length > 4) {
    return false
  }
  let style: '_' | '**' | null = null
  let hasSeverity = false
  for (const part of parts) {
    const parsed = labelSpanKind(part)
    if (!parsed) {
      return false
    }
    if (style === null) {
      style = parsed.style
    } else if (parsed.style !== style) {
      return false
    }
    if (SEVERITY_SPAN.test(part)) {
      hasSeverity = true
    } else if (!isShortCategoryLabel(parsed.text)) {
      return false
    }
  }
  return hasSeverity
}

function stripLeadingBadges(first: string): string | null {
  const direct = LEADING_SEVERITY_SPAN.exec(first)
  if (direct) {
    return first.slice(direct[0].length).replace(LEADING_SEPARATORS, '')
  }
  const bar = /^(_[^_*\n]+_|\*\*[^_*\n]+\*\*)\s*[|·•]\s*/.exec(first)
  if (!bar) {
    return null
  }
  const category = labelSpanKind(bar[1])
  if (!category || !isShortCategoryLabel(category.text)) {
    return null
  }
  const afterBar = first.slice(bar[0].length)
  const severity = LEADING_SEVERITY_SPAN.exec(afterBar)
  if (!severity) {
    return null
  }
  const severityParsed = labelSpanKind(severity[0])
  if (!severityParsed || severityParsed.style !== category.style) {
    return null
  }
  return afterBar.slice(severity[0].length).replace(LEADING_SEPARATORS, '')
}

/** The body without the severity the row draws as a badge: a bot's opening line of labels goes
 *  ("_⚠️ Potential issue_ | _🟠 Major_"); a line that goes on to say something keeps its words
 *  ("**Critical:** The handler drops errors" becomes "The handler drops errors"). */
export function withoutSeverityLine(body: string): string {
  const badge = pictureBadgeLine(body)
  if (badge) {
    const rest = body.slice(badge.end)
    return rest.trim() ? rest : body
  }
  const text = body.trimStart()
  const end = text.indexOf('\n')
  const first = end === -1 ? text : text.slice(0, end)
  const rest = text.slice(first.length)
  if (first.length > SEVERITY_HEAD_CHARS || !SEVERITY_PATTERN.test(first)) {
    return body
  }
  if (isLabelOnlyLine(first)) {
    // A one-line finding keeps its words.
    return rest.trim() ? rest : body
  }
  const words = stripLeadingBadges(first)
  if (words === null) {
    return body
  }
  if (!words.trim()) {
    return rest.trim() ? rest : body
  }
  return words + rest
}
