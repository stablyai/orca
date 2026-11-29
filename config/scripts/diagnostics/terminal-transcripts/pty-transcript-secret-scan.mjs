// Finds account identifiers and credentials in a captured PTY transcript before it is committed.
import os from 'node:os'

// Preserve span length: shorter redaction reflows captured wrapping/columns and destroys evidence.
const EMAIL_DOMAIN = '@example.com'
const PLACEHOLDER_UUID = '00000000-0000-4000-8000-000000000000'

// Lookbehind alternatives that let a home folder sit flush against them: line start, a non-path char,
// a CSI sequence, or an OSC 7 file://host.
// oxlint-disable-next-line no-control-regex -- a CSI sequence is ESC-framed by definition.
const PATH_BOUNDARY = /(?:^|[^\w.~-]|\x1b\[[0-?]*[ -/]*[@-~]|file:\/\/[\w.-]*)/.source
// Windows matches `Users` case-insensitively and JSON escapes double each backslash. Lowercase
// `/users/` without a drive is usually a URL route, so only a drive or a backslash opens that spelling.
const WINDOWS_SEPARATOR = String.raw`(?:\\{1,2}|\/)`
const WINDOWS_USERS = String.raw`(?:[A-Za-z]:${WINDOWS_SEPARATOR}|(?<!\\)\\{1,2})[Uu][Ss][Ee][Rr][Ss]${WINDOWS_SEPARATOR}`
const UNIX_HOME = String.raw`[\\/](?:Users|home)[\\/]`
// A whole-name UUID or an email's local part belongs to those patterns, which own their placeholders.
const UUID_NAME = String.raw`[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![\w.-])`
const EMAIL_TAIL = String.raw`[\w.%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`
const HOME_DIRECTORY_USER_RE = new RegExp(
  String.raw`(?<=${PATH_BOUNDARY}(?:${UNIX_HOME}|${WINDOWS_USERS}))(?!${UUID_NAME})[A-Za-z0-9._-]+(?!${EMAIL_TAIL})`,
  'g'
)

/** Ordered most-specific first; the first pattern to claim a span owns it. */
function buildPatterns() {
  const patterns = [
    { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g },
    { kind: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{20,}/g },
    { kind: 'google-refresh-token', re: /\b1\/\/[0-9A-Za-z_-]{20,}/g },
    { kind: 'vendor-key', re: /\b(?:sk-|ghp_|gho_|github_pat_|xoxb-|xoxp-)[A-Za-z0-9_-]{16,}/g },
    { kind: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
    // Catch whoever recorded the transcript, not just the user running the scan; the name is the span.
    { kind: 'home-directory-user', re: HOME_DIRECTORY_USER_RE },
    // Before the local names so a whole address is replaced, never just the part matching this host.
    { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
    // UUIDs can identify resumable agy sessions, projects or installations, so redact operator identifiers too.
    { kind: 'uuid', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
    { kind: 'opaque-token', re: /\b[A-Za-z0-9_-]{40,}\b/g }
  ]
  // After home-directory-user: a short local name inside a longer recorded one must not claim part of it.
  const localAt = patterns.findIndex((pattern) => pattern.kind === 'opaque-token')
  for (const [kind, value] of personalLocalNames()) {
    patterns.splice(localAt, 0, { kind, re: literalPattern(value) })
  }
  return patterns
}

/** Names of the scanning host, skipping ones too short to be specific. */
function localNames() {
  return [
    ['local-hostname', os.hostname()],
    ['local-username', os.userInfo().username]
  ].filter(([, value]) => value.length >= 3)
}

/**
 * Local names worth a literal pattern. One whose every match would be exempt (a generic account such
 * as a CI `runner`) gets none: its exempt match would still claim the span and hide a token or the
 * hostname around it.
 */
function personalLocalNames() {
  return localNames().filter(([kind, value]) => !isAlreadyScrubbed(kind, value, []))
}

function literalPattern(value) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
}

/**
 * @param {string} text raw transcript, escapes intact
 * @returns {{kind: string, line: number, column: number, index: number, match: string}[]}
 */
export function scanTranscriptForSecrets(text) {
  const claimed = []
  const findings = []
  const personalNames = personalLocalNames().map(([, value]) => value)
  for (const { kind, re } of buildPatterns()) {
    re.lastIndex = 0
    let match = re.exec(text)
    while (match !== null) {
      const start = match.index
      const end = start + match[0].length
      if (!claimed.some(([from, to]) => start < to && end > from)) {
        claimed.push([start, end])
        if (!isAlreadyScrubbed(kind, match[0], personalNames)) {
          findings.push({ kind, index: start, match: match[0], ...locate(text, start) })
        }
      }
      match = re.exec(text)
    }
  }
  return findings.sort((left, right) => left.index - right.index)
}

// Recognize own placeholders so scrubbed fixtures can pass clean verification.
const PLACEHOLDER_DOMAIN_RE = /@(?:example\.(?:com|org|net)|localhost)$/i
// Shared is macOS's all-users folder, not an account.
const GENERIC_HOME_USER_RE = /^(?:user\d*|someuser|runner|Shared)$/i

function isAlreadyScrubbed(kind, match, personalNames) {
  if (kind === 'email') {
    // Email claims before the local names, so a placeholder domain must not hide this host's name.
    const localPart = match.slice(0, match.lastIndexOf('@'))
    return (
      PLACEHOLDER_DOMAIN_RE.test(match) && !personalNames.some((name) => localPart.includes(name))
    )
  }
  if (kind === 'uuid') {
    return match.toLowerCase() === PLACEHOLDER_UUID
  }
  // A generic name stays a placeholder even on a host whose account carries that name.
  if (
    (kind === 'home-directory-user' || kind === 'local-username') &&
    GENERIC_HOME_USER_RE.test(match)
  ) {
    return true
  }
  return /^(.)\1*$/.test(match)
}

function locate(text, index) {
  let line = 1
  let lineStart = 0
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) {
      line += 1
      lineStart = cursor + 1
    }
  }
  return { line, column: index - lineStart + 1 }
}

/** Same-length stand-in so redaction cannot reflow the captured screen. */
export function placeholderFor(kind, length) {
  if (kind === 'uuid' && length === PLACEHOLDER_UUID.length) {
    return PLACEHOLDER_UUID
  }
  if (kind === 'email' && length > EMAIL_DOMAIN.length) {
    return 'u'.repeat(length - EMAIL_DOMAIN.length) + EMAIL_DOMAIN
  }
  return kind === 'local-username' || kind === 'local-hostname' || kind === 'home-directory-user'
    ? 'x'.repeat(length)
    : 'X'.repeat(length)
}

/** @returns {{text: string, redacted: number}} */
export function redactTranscript(text) {
  const findings = scanTranscriptForSecrets(text)
  let out = ''
  let cursor = 0
  for (const finding of findings) {
    out += text.slice(cursor, finding.index)
    out += placeholderFor(finding.kind, finding.match.length)
    cursor = finding.index + finding.match.length
  }
  return { text: out + text.slice(cursor), redacted: findings.length }
}

export function formatFindings(label, findings) {
  if (findings.length === 0) {
    return `${label}: clean — no account identifier or credential shapes found.`
  }
  const rows = findings.map(
    (finding) => `  ${finding.line}:${finding.column}  ${finding.kind}  ${preview(finding.match)}`
  )
  return [`${label}: ${findings.length} finding(s) — scrub before committing.`, ...rows].join('\n')
}

// Use codepoints: formatter turns escaped control-byte classes into raw bytes, making this transcript gate binary and unreviewable in VCS.
function preview(value) {
  const head = value.length <= 24 ? value : `${value.slice(0, 21)}...`
  let printable = ''
  for (const char of head) {
    printable += (char.codePointAt(0) ?? 0) < 0x20 ? '?' : char
  }
  return printable
}
