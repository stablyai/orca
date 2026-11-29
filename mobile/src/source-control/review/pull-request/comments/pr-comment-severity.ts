export type PrCommentSeverity = 'critical' | 'major' | 'minor' | 'trivial'

const SEVERITY_BY_WORD: Record<string, PrCommentSeverity> = {
  critical: 'critical',
  major: 'major',
  minor: 'minor',
  trivial: 'trivial',
  nitpick: 'trivial'
}

// No lookbehind: WebKit before Safari 16.4 cannot parse it, and the page would not load.
// Review bots (CodeRabbit and similar) open a finding with an emphasised severity, e.g. "_🟠 Major_" or "**Major**".
const SEVERITY_PATTERN =
  /(?:^|[^a-z0-9])(?:_|\*\*)(?:[^_*\n]{0,7}[^a-z_*\n])?(critical|major|minor|trivial|nitpick)(?![a-z])[^_*\n]{0,8}(?:_|\*\*)(?![a-z0-9])/i
const SEVERITY_HEAD_CHARS = 160

export function prCommentSeverity(body: string): PrCommentSeverity | null {
  const word = body.slice(0, SEVERITY_HEAD_CHARS).match(SEVERITY_PATTERN)?.[1]
  return word ? (SEVERITY_BY_WORD[word.toLowerCase()] ?? null) : null
}

/** The body without a bot's opening severity line ("_⚠️ Potential issue_ | _🟠 Major_"); the row draws it as a badge. */
export function withoutSeverityLine(body: string): string {
  const text = body.trimStart()
  const end = text.indexOf('\n')
  const first = end === -1 ? text : text.slice(0, end)
  const rest = text.slice(first.length)
  // A one-line finding keeps its words.
  return first.length <= SEVERITY_HEAD_CHARS && SEVERITY_PATTERN.test(first) && rest.trim()
    ? rest
    : body
}
