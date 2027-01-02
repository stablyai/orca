import { iterateLines } from '../../text/line-iteration'

/** Carries the sign-in link of an in-flight `codex login` from main to every window. */
export const CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL = 'codexAccounts:pendingLoginUrlChanged'

/** Stands in for the link while an older Codex on Windows, which shares no link, has the sign-in
 *  page open in the browser itself. */
export const CODEX_OPENED_BROWSER_ITSELF = 'codex-opened-browser'

/** The rejection a cancelled `codex login` produces; the Accounts pane reads it to keep a cancellation out of the error toast. */
export const CODEX_LOGIN_CANCELLED_MESSAGE = 'Codex sign-in was cancelled.'

/** The rejection a Codex sign-in produces when its console closes before credentials are written. */
export const CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE = "Codex sign-in didn't finish"

// Codex app-server sends this only for a login that is not ChatGPT (API key or Bedrock); missing auth reads differently.
const CODEX_API_KEY_RATE_LIMIT_ERROR_RE = /chatgpt authentication required to read rate limits/i

// Codex app-server sends this when it finds no login in any credential store.
const CODEX_SIGN_IN_MISSING_ERROR_RE = /codex account authentication required to read rate limits/i

const CODEX_AUTH_ERROR_PATTERNS = [
  /access token could not be refreshed/i,
  /authentication session could not be refreshed/i,
  /refresh token (?:has expired|was already used|was revoked)/i,
  /you have since logged out or signed in to another account/i,
  /please (?:log out and )?sign in again/i,
  /please reauthenticate/i,
  /not logged in/i,
  /sign in with chatgpt/i,
  /token data is not available/i,
  /auth (?:is missing|tokens are missing|does not expose)/i,
  // API-key-only homes lack ChatGPT tokens, so account/rateLimits/read cannot recover through a fallback read.
  /chatgpt authentication required/i
]
const CODEX_USAGE_AUTH_REJECTION_PATTERNS = [
  /\btoken_(?:revoked|expired|invalidated)\b/i,
  /invalidated oauth token/i,
  /backend-api\/wham\/usage failed: 401\b/i
]
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, 'g')

export function isCodexAuthError(error: string | null | undefined): boolean {
  const message = error?.trim()
  if (!message) {
    return false
  }
  return CODEX_AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(message))
}

/** A Codex usage failure that only signing in to the same account again can fix. */
export function isCodexUsageSignInRequired(limits: {
  provider: string
  error: string | null
  usageMetadata?: { failureKind?: string; unverifiableOwner?: boolean }
}): boolean {
  const { error, usageMetadata } = limits
  if (limits.provider !== 'codex' || !error || usageMetadata?.unverifiableOwner) {
    return false
  }
  if (usageMetadata?.failureKind) {
    return usageMetadata.failureKind === 'stale-token'
  }
  return (
    isCodexAuthError(error) ||
    CODEX_USAGE_AUTH_REJECTION_PATTERNS.some((pattern) => pattern.test(error))
  )
}

/** The login has no ChatGPT usage to read (API key, Bedrock, unreadable); no refresh or sign-in changes that. */
export function isCodexUsageUnavailable(limits: {
  provider: string
  usageMetadata?: { failureKind?: string }
}): boolean {
  return limits.provider === 'codex' && limits.usageMetadata?.failureKind === 'usage-unavailable'
}

export function isCodexApiKeyRateLimitError(error: string | null | undefined): boolean {
  return CODEX_API_KEY_RATE_LIMIT_ERROR_RE.test(error?.trim() ?? '')
}

export function isCodexSignInMissingError(error: string | null | undefined): boolean {
  return CODEX_SIGN_IN_MISSING_ERROR_RE.test(error?.trim() ?? '')
}

export function extractCodexAuthError(output: string | null | undefined): string | null {
  if (!output) {
    return null
  }

  let cleanPrefix = ''
  for (const rawLine of iterateLines(output)) {
    const line = rawLine.replace(ANSI_ESCAPE_RE, '').trim()
    if (!line) {
      continue
    }
    if (isCodexAuthError(line)) {
      return line.slice(0, 4_000)
    }
    if (cleanPrefix.length < 4_000) {
      cleanPrefix = cleanPrefix ? `${cleanPrefix}\n${line}` : line
      cleanPrefix = cleanPrefix.slice(0, 4_000)
    }
  }

  return isCodexAuthError(cleanPrefix) ? cleanPrefix : null
}
