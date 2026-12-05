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
// Any backslash makes it a Windows-style path, so its name follows the Windows rule below.
const BACKSLASH_HOME = String.raw`(?:\\(?:Users|home)[\\/]|\/(?:Users|home)\\)`
const UNIX_HOME = String.raw`\/(?:Users|home)\/`
// A whole-name UUID or an email's local part belongs to those patterns, which own their placeholders.
// A Windows profile keeps only the whole-UUID case: an `@` there must not split the component.
const UUID_HEX = String.raw`[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}`
const UUID_NAME = String.raw`${UUID_HEX}(?![\w.-])`
const EMAIL_TAIL = String.raw`[\w.%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`
const HOME_NAME = String.raw`(?!${UUID_NAME})[A-Za-z0-9._-]+(?!${EMAIL_TAIL})`
// A Windows profile is never claimed in part: any shorter rule would leave the rest of the folder
// name readable while a rescan saw only the placeholder and passed. When a separator closes it, the
// span is everything up to that separator whatever it holds (spaces, `@`, any length). Otherwise it
// is the run of characters legal in a Windows file name, so a prompt's `>` or a closing quote ends it.
// A `"` or a control character always ends it: Windows forbids both in a name, and a `"` closes the
// JSON or shell string the path sits in (JSON escapes one inside a string as `\"`, a separator).
const WINDOWS_COMPONENT_CHAR = String.raw`[^\\/"\x00-\x1f\x7f]`
const WINDOWS_LEGAL_CHAR = String.raw`[^\\/:*?"<>|\x00-\x1f\x7f]`
const WINDOWS_PROFILE = String.raw`(?!${UUID_HEX}[\\/])${WINDOWS_COMPONENT_CHAR}+(?=[\\/])|(?!${UUID_HEX}(?!${WINDOWS_LEGAL_CHAR}))${WINDOWS_LEGAL_CHAR}+`
const HOME_DIRECTORY_USER_RE = new RegExp(
  String.raw`(?<=${PATH_BOUNDARY}(?:${WINDOWS_USERS}|${BACKSLASH_HOME}))(?:${WINDOWS_PROFILE})|(?<=${PATH_BOUNDARY}${UNIX_HOME})${HOME_NAME}`,
  'g'
)

/**
 * Ordered most-specific first; the first reported match owns its span.
 * @param {[string, string][]} localNames
 */
function buildPatterns(localNames) {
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
  patterns.splice(
    localAt,
    0,
    ...localNames.map(([kind, value]) => ({ kind, re: literalPattern(value) }))
  )
  return patterns
}

// Account names that identify no one, so a home folder carrying one is an approved placeholder. The
// digit run is bounded so a placeholder stays far shorter than an opaque token and cannot hide one.
// Shared is macOS's all-users folder, not an account.
const GENERIC_ACCOUNT_RE = /^(?:user\d{0,3}|someuser|runner|Shared)$/i

/**
 * Names of the scanning host that get a literal pattern, longest first so a name inside another (an
 * account inside the hostname) cannot claim part of it and leave the rest readable. Skipped: names
 * too short to be specific, names that already read as a placeholder, and a generic account such as
 * a CI `runner`, which identifies no one and so is reported nowhere, standalone or in a home folder.
 * A personal account or the hostname is reported wherever it appears outside an approved placeholder.
 * @returns {[string, string][]}
 */
function localNames() {
  const names = [
    ['local-hostname', os.hostname()],
    ['local-username', os.userInfo().username]
  ].filter(
    ([kind, value]) =>
      value.length >= 3 &&
      !isRepeatedChar(value) &&
      !(kind === 'local-username' && GENERIC_ACCOUNT_RE.test(value))
  )
  // Stable sort: on a tie the hostname keeps precedence.
  return names.sort(([, left], [, right]) => right.length - left.length)
}

function literalPattern(value) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
}

/**
 * @param {string} text raw transcript, escapes intact
 * @returns {{kind: string, line: number, column: number, index: number, match: string}[]}
 */
export function scanTranscriptForSecrets(text) {
  const names = localNames()
  const personalNames = names.map(([, value]) => value)
  // A reported finding owns its span. An approved placeholder owns nothing, so it can never hide an
  // independent token or hostname; it only keeps a local name wholly inside it from rewriting it.
  const reported = []
  const placeholders = []
  const findings = []
  for (const { kind, re } of buildPatterns(names)) {
    const isLocalName = kind === 'local-hostname' || kind === 'local-username'
    re.lastIndex = 0
    for (let match = re.exec(text); match !== null; match = re.exec(text)) {
      const start = match.index
      const end = start + match[0].length
      if (reported.some(([from, to]) => start < to && end > from)) {
        continue
      }
      if (isLocalName && placeholders.some(([from, to]) => start >= from && end <= to)) {
        continue
      }
      if (isAlreadyScrubbed(kind, match[0], personalNames)) {
        placeholders.push([start, end])
        continue
      }
      reported.push([start, end])
      findings.push({ kind, index: start, match: match[0] })
    }
  }
  return locateAll(
    text,
    findings.sort((left, right) => left.index - right.index)
  )
}

// Recognize own placeholders so scrubbed fixtures can pass clean verification.
const PLACEHOLDER_DOMAIN_RE = /@(?:example\.(?:com|org|net)|localhost)$/i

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
  if (kind === 'home-directory-user' && GENERIC_ACCOUNT_RE.test(match)) {
    return true
  }
  return isRepeatedChar(match)
}

function isRepeatedChar(value) {
  return /^(.)\1*$/.test(value)
}

/** Adds line and column in one forward pass over findings already sorted by index. */
function locateAll(text, findings) {
  let line = 1
  let lineStart = 0
  let cursor = 0
  return findings.map((finding) => {
    for (; cursor < finding.index; cursor += 1) {
      if (text.charCodeAt(cursor) === 10) {
        line += 1
        lineStart = cursor + 1
      }
    }
    return { ...finding, line, column: finding.index - lineStart + 1 }
  })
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

// One pass can leave a remainder a rescan finds: a local name claims part of a longer token, and only
// its placeholder lets the rest read as one token. Every pass keeps each length, so repeat until clean.
// Chains are one step deep in practice; the bound only stops a pathological input.
const MAX_REDACTION_PASSES = 4

/**
 * Callers that write the result must refuse to when `residual` is non-empty.
 * @returns {{text: string, redacted: number, residual: ReturnType<typeof scanTranscriptForSecrets>}}
 */
export function redactTranscript(text) {
  let current = text
  let redacted = 0
  let findings = scanTranscriptForSecrets(current)
  for (let pass = 0; pass < MAX_REDACTION_PASSES && findings.length > 0; pass += 1) {
    current = replaceFindings(current, findings)
    redacted += findings.length
    findings = scanTranscriptForSecrets(current)
  }
  return { text: current, redacted, residual: findings }
}

function replaceFindings(text, findings) {
  let out = ''
  let cursor = 0
  for (const finding of findings) {
    out += text.slice(cursor, finding.index)
    out += placeholderFor(finding.kind, finding.match.length)
    cursor = finding.index + finding.match.length
  }
  return out + text.slice(cursor)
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
