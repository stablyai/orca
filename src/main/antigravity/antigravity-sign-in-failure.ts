import {
  ANTIGRAVITY_ACCOUNT_INELIGIBLE,
  ANTIGRAVITY_SUBSCRIPTION_REQUIRED
} from '../../shared/agent-accounts/antigravity/antigravity-sign-in-sentences'
import { redactString } from '../../shared/observability/redactor'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../shared/terminal/protocol/escape/ansi-escape-sequences'

export const SIGN_IN_FAILED = 'Google sign-in for Antigravity failed. Start sign-in again.'

const MAX_LOG_SUMMARY_CHARS = 300
const MAX_USER_DETAIL_CHARS = 200

// Redact any URL with a query string or fragment before generic redaction (allowing IPv6 brackets
// and parens in the authority/path) so percent-encoded or custom OAuth params cannot bypass it.
const SENSITIVE_URL_PATTERN = /https?:\/\/[^\s"'<>]*[?#][^\s"'<>]*/gi
const GOOGLE_SECRET_PATTERN =
  /(?<![A-Za-z0-9._-])(?:ya29\.[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9._-])|(?<![A-Za-z0-9/_-])(?:1\/\/[A-Za-z0-9._-]{16,}|4\/[0-9A-Za-z_-]{15,})(?![A-Za-z0-9/_-])|(?<![\w-])(?:auth(?:orization)?[-_]?code|oauth[-_]?code)\s*[:=]\s*\S+/gi
// Exclude semver specs like `antigravity-cli@1.5.24`; allow trailing sentence punctuation.
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!\d+\.\d+)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g
const REDACTED_TAG_PATTERN = /\[redacted(?::[^\]]+)?\]/g
const STACK_FRAME_PATTERN = /^(?:at\s|File\s"|Traceback\b)/i
const OPAQUE_TOKEN_MIN_CHARS = 48
const SEMVER_SPEC_PATTERN =
  /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+@\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/
const PLAIN_URL_PATTERN = /^https?:\/\/[^\s"'`<>(),;[\]{}]+$/i
const ABSOLUTE_PATH_PATTERN = /^(?:[A-Za-z]:[\\/]|[.~]?\/)[^:]+$/
const LOWERCASE_REL_PATH_PATTERN = /^[a-z0-9._@-]+(?:\/[a-z0-9._@-]+)+$/
const TYPED_REL_PATH_PATTERN =
  /^(?:[A-Za-z0-9._@-]{1,32}\/){1,7}[A-Za-z0-9._@-]{1,32}\.[a-z][a-z0-9]{0,5}$/i
const OPAQUE_TOKEN_CHARS = /^[A-Za-z0-9._~+/=-]{48,}$/
const OPAQUE_EMBEDDED_PATTERN =
  /(?<![A-Za-z0-9._~+/=-])[A-Za-z0-9._~+/=-]{48,}(?![A-Za-z0-9._~+/=-])/g

function isPathOrSemver(value: string): boolean {
  return (
    SEMVER_SPEC_PATTERN.test(value) ||
    PLAIN_URL_PATTERN.test(value) ||
    ABSOLUTE_PATH_PATTERN.test(value) ||
    LOWERCASE_REL_PATH_PATTERN.test(value) ||
    TYPED_REL_PATH_PATTERN.test(value)
  )
}

/** Redacts >=48-char unlabelled opaque/base64 tokens while sparing paths, plain URLs, and semver specs. */
function redactOpaqueTokens(input: string): string {
  return input.replace(/[^\s"'`<>(),;[\]{}]+/g, (segment) => {
    const trimmed = segment.replace(/:+$/, '')
    if (trimmed.length < OPAQUE_TOKEN_MIN_CHARS || isPathOrSemver(trimmed)) {
      return segment
    }
    if (OPAQUE_TOKEN_CHARS.test(trimmed)) {
      return `[redacted]${segment.slice(trimmed.length)}`
    }
    return segment.replace(OPAQUE_EMBEDDED_PATTERN, (match) =>
      isPathOrSemver(match) ? match : '[redacted]'
    )
  })
}

/** Strips ANSI/control chars and redacts tokens, sensitive URLs, and emails from agy output. */
function sanitizeAgyLoginOutput(raw: string, truncated = false): string {
  // Fail closed when the 4 KB tail overflowed: the cut may have removed a token prefix or PEM
  // BEGIN header, leaving an unrecognisable credential suffix.
  if (truncated) {
    return ''
  }
  const plain = stripAnsiEscapeSequences(raw).replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
  return redactOpaqueTokens(
    redactString(plain.replace(SENSITIVE_URL_PATTERN, '[redacted]'))
      .replace(GOOGLE_SECRET_PATTERN, '[redacted]')
      .replace(EMAIL_PATTERN, '[redacted]')
      .replace(REDACTED_TAG_PATTERN, '[redacted]')
  )
}

/** Single-line, secret-free, length-bounded tail of agy output for host logs. */
export function agyLoginLogSummary(output: string, options?: { truncated?: boolean }): string {
  const collapsed = sanitizeAgyLoginOutput(output, options?.truncated).replace(/\s+/g, ' ').trim()
  if (collapsed.length <= MAX_LOG_SUMMARY_CHARS) {
    return collapsed
  }
  return `…${collapsed.slice(-(MAX_LOG_SUMMARY_CHARS - 1)).trimStart()}`
}

/** Short, user-readable reason from pre-link agy output when safe to show, else null. */
function agyPreLinkFailureDetail(output: string, truncated = false): string | null {
  const lines = sanitizeAgyLoginOutput(output, truncated)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const firstIndex = lines.findIndex((line) => !STACK_FRAME_PATTERN.test(line))
  if (firstIndex === -1) {
    return null
  }
  const first = lines[firstIndex]!
  const next = lines[firstIndex + 1]
  const combined =
    first.endsWith(',') && next && !STACK_FRAME_PATTERN.test(next) ? `${first} ${next}` : first
  const candidate = combined.replace(/\s+/g, ' ').trim()
  if (/^[{[]/.test(candidate)) {
    return null
  }
  const readable = candidate.replace(REDACTED_TAG_PATTERN, '').replace(/[^A-Za-z0-9]+/g, '')
  if (readable.length < 3) {
    return null
  }
  return candidate.length > MAX_USER_DETAIL_CHARS
    ? `${candidate.slice(0, MAX_USER_DETAIL_CHARS - 1).trimEnd()}…`
    : candidate
}

/** What a failed `agy acp --login` says, from its output. */
export function agyLoginFailure(
  output: string,
  options?: { beforeLink?: boolean; truncated?: boolean }
): string {
  if (output.includes('SUBSCRIPTION_REQUIRED')) {
    return ANTIGRAVITY_SUBSCRIPTION_REQUIRED
  }
  if (/onboarding failed|ineligible/i.test(output)) {
    return ANTIGRAVITY_ACCOUNT_INELIGIBLE
  }
  // agy 1.5.16: `couldn't log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."`
  if (/invalid_grant/i.test(output)) {
    return "Google didn't accept that code. Sign in again to get a new one."
  }
  if (/access_denied|denied access|cancelled/i.test(output)) {
    return 'Google sign-in for Antigravity was not approved. Start sign-in again.'
  }
  if (options?.beforeLink) {
    const detail = agyPreLinkFailureDetail(output, options.truncated)
    if (detail) {
      return `Could not start Antigravity sign-in: ${detail}`
    }
  }
  return SIGN_IN_FAILED
}
