export const ANTIGRAVITY_VERIFICATION_REQUIRED = 'Verification Required'
export const GOOGLE_ACCOUNT_VERIFICATION_HELP =
  'https://support.google.com/accounts/answer/15437069'

export function isAntigravityVerificationNotice(text: string): boolean {
  return /^\u26a0[\ufe0e\ufe0f]?[ \t]+Verification Required$/.test(text.trim())
}

const CHALLENGE_PATHS = new Set(['/signin/continue', '/v3/signin/continue'])
const CHALLENGE_PARAMS = new Set(['plt', 'continue', 'sarp', 'scc', 'flowName'])
const GOOGLE_VERIFICATION_SUCCESS =
  'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini'

/** Only an existing provider error's explicit challenge, with Google's service-owned return URL. */
export function antigravityVerificationUrl(frame: string | undefined): string | null {
  const candidate = frame?.match(/\bvalidation_url"?[ \t]*:[ \t]*"?(https:\/\/[^\s"\\\]]+)/)?.[1]
  if (!candidate || !URL.canParse(candidate)) {
    return null
  }

  const url = new URL(candidate)
  if (
    url.origin !== 'https://accounts.google.com' ||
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
