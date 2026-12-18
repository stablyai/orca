export const ANTIGRAVITY_VERIFICATION_REQUIRED = 'Verification Required'
export const GOOGLE_ACCOUNT_VERIFICATION_HELP =
  'https://support.google.com/accounts/answer/15437069'
export const GOOGLE_ACCOUNT_VERIFICATION_HELP_HOST = 'support.google.com'
export const GOOGLE_VERIFICATION_CHALLENGE_HOST = 'accounts.google.com'

const MAX_VERIFICATION_NOTICE_LENGTH = 256
const MAX_VERIFICATION_FRAME_LENGTH = 32_768
const MAX_VALIDATION_URL_LENGTH = 2_048

export function isAntigravityVerificationNotice(text: string): boolean {
  if (text.length > MAX_VERIFICATION_NOTICE_LENGTH) {
    return false
  }
  return /^\u26a0[\ufe0e\ufe0f]?[ \t]+Verification Required$/.test(text.trim())
}

const CHALLENGE_PATHS = new Set(['/signin/continue', '/v3/signin/continue'])
const CHALLENGE_PARAMS = new Set(['plt', 'continue', 'sarp', 'scc', 'flowName', 'authuser'])
const GOOGLE_VERIFICATION_SUCCESS =
  'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini'
const QUOTED_VALIDATION_URL = /"validation_url"[ \t]*:[ \t]*"(https:\/\/[^"\s]+)"/
const PLAIN_VALIDATION_URL = /\bvalidation_url[ \t]*:[ \t]*(https:\/\/[^\s"'\\\]},)]+)/
const CHALLENGE_URL_IN_TEXT =
  /https:\/\/accounts\.google\.com\/(?:v3\/)?signin\/continue\?[^\s"'<>\\\])]+/g
const VERIFICATION_REQUIRED_TEXT =
  /\bVALIDATION_REQUIRED\b|account verification is required|verify your account to continue/i

function extractValidationUrlCandidate(frame: string): string | null {
  const quoted = QUOTED_VALIDATION_URL.exec(frame)?.[1]
  if (quoted) {
    // Go's encoding/json escapes `&` as `\u0026`; reject any other escape sequence.
    const unescaped = quoted.replace(/\\u0026/gi, '&')
    return unescaped.includes('\\') ? null : unescaped
  }
  return PLAIN_VALIDATION_URL.exec(frame)?.[1] ?? null
}

function validateAntigravityVerificationUrl(candidate: string | null): string | null {
  if (!candidate || candidate.length > MAX_VALIDATION_URL_LENGTH) {
    return null
  }

  // Avoid URL.canParse: shared with mobile (Hermes and iOS <17 WebKit lack it).
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  if (
    url.origin !== `https://${GOOGLE_VERIFICATION_CHALLENGE_HOST}` ||
    !CHALLENGE_PATHS.has(url.pathname) ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.getAll('continue').length !== 1 ||
    url.searchParams.get('continue') !== GOOGLE_VERIFICATION_SUCCESS ||
    !url.searchParams.get('plt') ||
    [...url.searchParams.keys()].some((key) => !CHALLENGE_PARAMS.has(key))
  ) {
    return null
  }
  return url.href
}

/** Only an existing provider error's explicit challenge, with Google's service-owned return URL. */
export function antigravityVerificationUrl(frame: string | undefined): string | null {
  if (!frame || frame.length > MAX_VERIFICATION_FRAME_LENGTH) {
    return null
  }
  return validateAntigravityVerificationUrl(extractValidationUrlCandidate(frame))
}

/** Extracts Google's explicit account-verification challenge URL from `agy login` output. */
export function antigravityVerificationUrlFromLoginOutput(
  output: string | undefined
): string | null {
  if (!output || output.length > MAX_VERIFICATION_FRAME_LENGTH) {
    return null
  }
  const structuredCandidate = extractValidationUrlCandidate(output)
  if (structuredCandidate !== null) {
    return validateAntigravityVerificationUrl(structuredCandidate)
  }
  for (const match of output.matchAll(CHALLENGE_URL_IN_TEXT)) {
    const cleaned = match[0].replace(/[.;]+$/, '')
    const validated = validateAntigravityVerificationUrl(cleaned)
    if (validated) {
      return validated
    }
  }
  return null
}

export function isAntigravityVerificationRequiredText(output: string): boolean {
  return VERIFICATION_REQUIRED_TEXT.test(output)
}

export type AntigravityVerificationTarget = {
  kind: 'verify' | 'help'
  href: string
  host: string
}

export function antigravityVerificationTarget(
  frame: { kind?: string; payload?: { head?: string; truncated?: boolean } } | undefined
): AntigravityVerificationTarget {
  const url =
    frame?.kind === 'failure-notice' && !frame.payload?.truncated
      ? antigravityVerificationUrl(frame.payload?.head)
      : null
  return url
    ? { kind: 'verify', href: url, host: GOOGLE_VERIFICATION_CHALLENGE_HOST }
    : {
        kind: 'help',
        href: GOOGLE_ACCOUNT_VERIFICATION_HELP,
        host: GOOGLE_ACCOUNT_VERIFICATION_HELP_HOST
      }
}
