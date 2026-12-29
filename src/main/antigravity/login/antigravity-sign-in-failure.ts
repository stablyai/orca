import {
  antigravityVerificationUrlFromLoginOutput,
  isAntigravityVerificationRequiredText
} from '#shared/agent-accounts/antigravity/antigravity-account-verification'
import {
  ANTIGRAVITY_ACCOUNT_INELIGIBLE,
  ANTIGRAVITY_SUBSCRIPTION_REQUIRED,
  ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN
} from '#shared/agent-accounts/antigravity/antigravity-sign-in-sentences'
import { redactString } from '#shared/observability/redactor'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { isProxyAuthenticationError } from '../../network/system-proxy-pac-rules'
import type { SignInReason } from '../../telemetry/account-sign-in-telemetry'
import { agyLoginLink } from './antigravity-sign-in-url'

export const SIGN_IN_FAILED = 'Google sign-in for Antigravity failed. Start sign-in again.'

const MAX_LOG_SUMMARY_CHARS = 300
const MAX_USER_DETAIL_CHARS = 200
const OPAQUE_BLOB_MIN_CHARS = 64

// Redact any URL with a query string or fragment before generic redaction (allowing IPv6 brackets
// and parens in the authority/path) so percent-encoded or custom OAuth params cannot bypass it.
const SENSITIVE_URL_PATTERN = /https?:\/\/[^\s"'<>]*[?#][^\s"'<>]*/gi
const GOOGLE_SECRET_PATTERN =
  /(?<![A-Za-z0-9._-])(?:ya29\.[A-Za-z0-9._-]+|AIza[0-9A-Za-z_-]{20,})(?![A-Za-z0-9._-])|(?<![A-Za-z0-9/_-])(?:1\/\/[A-Za-z0-9._-]{16,}|4\/[0-9A-Za-z_-]{15,})(?![A-Za-z0-9/_-])|(?<![\w-])["']?(?:auth(?:orization)?[-_]?code|oauth[-_]?code)["']?\s*[:=]\s*(?:"[^"\\\r\n]*(?:\\.[^"\\\r\n]*)*"|'[^'\\\r\n]*(?:\\.[^'\\\r\n]*)*'|[^\s"',}\])]+|["'])+/gi
// Exclude semver specs like `antigravity-cli@1.5.24`; allow trailing punctuation and numeric domains.
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?(?![A-Za-z0-9.-]))[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-]|\.[A-Za-z0-9])/g
const REDACTED_TAG_PATTERN = /\[redacted(?::[^\]]+)?\]/g
const STACK_FRAME_PATTERN = /^(?:at\s|File\s"|Traceback\b)/i
// agy 1.5.x ends a failed login with `Error: couldn't log in: <cause>`.
const AGY_ERROR_LINE_PATTERN = /^Error:(?:\s*couldn't log in:)?\s*(.*)$/i
// Go's url.Error prefix, e.g. `Post "https://oauth2.googleapis.com/token": `. The redactor reads
// `token": dial` as a credential assignment and garbles the reason, and the URL adds nothing.
const GO_POST_URL_ERROR_PREFIX = /\bPost "(?:[^"\\\r\n]|\\.)*":\s*/g
const NETWORK_FAILURE_DETAIL_PATTERN =
  /\b(?:dial tcp|lookup\s+\S+|i\/o timeout|context deadline exceeded|connection refused|connection reset|network is unreachable|no such host|proxyconnect|socks connect|tls handshake|eof|network error)\b/i

/** Strips ANSI/control chars and redacts tokens, sensitive URLs, and emails from agy output. */
function sanitizeAgyLoginOutput(raw: string, truncated = false): string {
  // Fail closed when the 4 KB tail overflowed: the cut may have removed a token prefix or PEM
  // BEGIN header, leaving an unrecognisable credential suffix.
  if (truncated) {
    return ''
  }
  const plain = stripAnsiEscapeSequences(raw).replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
  return redactString(plain.replace(SENSITIVE_URL_PATTERN, '[redacted]'))
    .replace(GOOGLE_SECRET_PATTERN, '[redacted]')
    .replace(EMAIL_PATTERN, '[redacted]')
    .replace(REDACTED_TAG_PATTERN, '[redacted]')
}

/** Single-line, secret-free, length-bounded tail of agy output for host logs. */
export function agyLoginLogSummary(output: string, options?: { truncated?: boolean }): string {
  const collapsed = sanitizeAgyLoginOutput(output, options?.truncated).replace(/\s+/g, ' ').trim()
  if (collapsed.length <= MAX_LOG_SUMMARY_CHARS) {
    return collapsed
  }
  return `…${sliceTailAtCodeUnitLimit(collapsed, MAX_LOG_SUMMARY_CHARS - 1).trimStart()}`
}

function sanitizedLines(output: string, truncated: boolean): string[] {
  return sanitizeAgyLoginOutput(output, truncated)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** `raw` as one bounded, user-readable line when safe to show, else null. */
function safeFailureDetail(raw: string): string | null {
  const candidate = raw.replace(/\s+/g, ' ').trim()
  if (/^[{[]/.test(candidate)) {
    return null
  }
  if (
    candidate.length >= OPAQUE_BLOB_MIN_CHARS &&
    !/\s/.test(candidate) &&
    !candidate.includes('/') &&
    !candidate.includes('\\')
  ) {
    return null
  }
  const readable = candidate.replace(REDACTED_TAG_PATTERN, '').replace(/[^A-Za-z0-9]+/g, '')
  if (readable.length < 3) {
    return null
  }
  return candidate.length > MAX_USER_DETAIL_CHARS
    ? `${sliceAtCodeUnitLimit(candidate, MAX_USER_DETAIL_CHARS - 1).trimEnd()}…`
    : candidate
}

/** Short, user-readable reason from pre-link agy output when safe to show, else null. */
function agyPreLinkFailureDetail(output: string, truncated = false): string | null {
  const lines = sanitizedLines(output, truncated)
  const firstIndex = lines.findIndex((line) => !STACK_FRAME_PATTERN.test(line))
  if (firstIndex === -1) {
    return null
  }
  const first = lines[firstIndex]!
  const next = lines[firstIndex + 1]
  return safeFailureDetail(
    first.endsWith(',') && next && !STACK_FRAME_PATTERN.test(next) ? `${first} ${next}` : first
  )
}

/** The reason agy's last `Error:` line after the link gives, when safe to show, else null. */
function agyPostLinkFailureDetail(
  output: string,
  truncated = false,
  afterPlan = false
): string | null {
  // Why: an `Error:` line printed before the link (e.g. a browser-open warning) is not why the
  // code exchange failed, so only output after the link may name the cause.
  const lines = output.split(/\r?\n/)
  const linkIndex = lines.findLastIndex((line) => agyLoginLink(line) !== null)
  if (linkIndex === -1 && !afterPlan) {
    return null
  }
  const afterLink = lines
    .slice(linkIndex + 1)
    .join('\n')
    .replace(GO_POST_URL_ERROR_PREFIX, '')
  for (const line of sanitizedLines(afterLink, truncated).toReversed()) {
    const cause = AGY_ERROR_LINE_PATTERN.exec(line)?.[1]
    if (cause) {
      return safeFailureDetail(cause)
    }
  }
  return null
}

/** Whether agy rejected `agy login --no-browser` as syntax it predates. */
export const isUnsupportedAgyLoginCommand = (output: string): boolean =>
  /(?:unknown command|unexpected argument) "login"|(?:unknown flag|flag provided but not defined): --?no-browser(?![\w-])/i.test(
    output
  )

export type AgyLoginFailureInfo = {
  error: string
  verificationRequired?: true
  verificationUrl?: string
}

function verificationFailureInfo(
  output: string,
  options?: { beforeLink?: boolean; truncated?: boolean }
): AgyLoginFailureInfo | null {
  const plain = stripAnsiEscapeSequences(output).replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '')
  let candidateText = plain
  if (!options?.beforeLink) {
    const lines = plain.split(/\r?\n/)
    const linkIndex = lines.findLastIndex((line) => agyLoginLink(line) !== null)
    if (linkIndex !== -1) {
      candidateText = lines.slice(linkIndex + 1).join('\n')
    }
  }
  const verificationUrl = options?.truncated
    ? null
    : antigravityVerificationUrlFromLoginOutput(candidateText)
  if (!verificationUrl && !isAntigravityVerificationRequiredText(candidateText)) {
    return null
  }
  return {
    error: ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN,
    verificationRequired: true,
    ...(verificationUrl ? { verificationUrl } : {})
  }
}

export type PlanResponse = 'single' | 'plan_multiple' | 'plan_unrecognized'
type Failure = { info: AgyLoginFailureInfo; reason: SignInReason; refused?: boolean }
type Options = {
  beforeLink?: boolean
  truncated?: boolean
  proxyFallbackReason?: string
  plan?: PlanResponse
}

function refusal(reason: SignInReason, error: string): Failure {
  return { info: { error }, reason, refused: true }
}

function agyLoginFailureInfo(output: string, options?: Options): Failure {
  const verification = verificationFailureInfo(output, options)
  if (verification) {
    return { info: verification, reason: 'verification_required', refused: true }
  }
  if (output.includes('SUBSCRIPTION_REQUIRED')) {
    return refusal('subscription_required', ANTIGRAVITY_SUBSCRIPTION_REQUIRED)
  }
  if (/unified Google session is active/i.test(output)) {
    return refusal(
      'unknown',
      'Antigravity is signed in with a unified Google session. Sign in again in Orca.'
    )
  }
  if (/no plan found for this account/i.test(output)) {
    return { reason: 'no_plan', info: { error: 'No Antigravity plan found for this account.' } }
  }
  if (options?.plan === 'plan_multiple') {
    return refusal('plan_multiple', "Orca can't add accounts with more than one plan yet.")
  }
  if (
    options?.plan === 'plan_unrecognized' ||
    (!options?.plan &&
      /billing plan selection is required|select a plan(?:\s+for\b[^:\n]*)?:|enter plan number\b/i.test(
        output
      ))
  ) {
    return refusal('plan_unrecognized', "Couldn't read this account's plans.")
  }
  if (/onboarding failed|ineligible/i.test(output)) {
    return refusal('ineligible', ANTIGRAVITY_ACCOUNT_INELIGIBLE)
  }
  // agy 1.5.16: `couldn't log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."`
  if (/invalid_grant/i.test(output)) {
    return refusal(
      'invalid_grant',
      "Google didn't accept that code. Sign in again to get a new one."
    )
  }
  if (/access_denied|denied access|cancelled/i.test(output)) {
    return refusal(
      'oauth_denied',
      'Google sign-in for Antigravity was not approved. Start sign-in again.'
    )
  }
  if (isProxyAuthenticationError(output)) {
    return {
      reason: 'network',
      info: {
        error:
          'Google sign-in for Antigravity failed: the network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.'
      }
    }
  }
  const detail = options?.beforeLink
    ? agyPreLinkFailureDetail(output, options.truncated)
    : agyPostLinkFailureDetail(output, options?.truncated, options?.plan === 'single')
  const network = NETWORK_FAILURE_DETAIL_PATTERN.test(detail ?? output)
  const reason = network ? 'network' : 'unknown'
  let error = SIGN_IN_FAILED
  if (detail && options?.beforeLink) {
    error = `Could not start Antigravity sign-in: ${detail}`
  } else if (detail) {
    error =
      network && options?.proxyFallbackReason
        ? options.proxyFallbackReason
        : `Google sign-in for Antigravity failed: ${detail.replace(/\.+$/, '')}. Start sign-in again.`
  }
  return { reason, info: { error } }
}

export function agyLoginFailure(output: string, options?: Options): string {
  return agyLoginFailureInfo(output, options).info.error
}

/** How one agy login run ended, null when it signed in. `exited`: agy ended with an exit code of
 *  its own rather than a signal. */
export type AgyLoginExit = null | {
  tail: string
  truncated: boolean
  beforeLink: boolean
  exited: boolean
}

export const agyLoginExitFailureInfo = (
  exit: AgyLoginExit,
  proxyFallbackReason?: string,
  plan?: PlanResponse
): Failure | null => exit && agyLoginFailureInfo(exit.tail, { ...exit, proxyFallbackReason, plan })
