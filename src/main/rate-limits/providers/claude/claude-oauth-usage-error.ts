import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { errorMessage } from '#shared/errors/error-message'

/** Claude refuses this login's subscription, usually because the plan ended. The login itself works. */
export const CLAUDE_NO_SUBSCRIPTION_MESSAGE =
  "Claude can't use this account's subscription. The plan may have ended, or a payment may be due."

export class OAuthUsageError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly skipPtyFallback: boolean,
    readonly retryAfterMs: number | null = null
  ) {
    super(message)
  }
}

/** The usage request threw before a usable body: a transport failure or malformed JSON. */
export class ClaudeUsageRequestError extends Error {
  readonly failureKind: 'network' | 'parse'

  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
    this.failureKind = classifyThrownUsageRequestError(cause)
  }
}

export async function createOAuthUsageError(res: Response): Promise<OAuthUsageError> {
  return new OAuthUsageError(
    await describeOAuthUsageError(res),
    res.status,
    // Auth/rate-limit responses are authoritative; falling back to /usage would needlessly spawn Claude.
    res.status === 401 || res.status === 403 || res.status === 429,
    res.status === 429 ? parseUsageRetryAfterMs(res.headers.get('retry-after')) : null
  )
}

async function describeOAuthUsageError(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json()
    const errorObj =
      data &&
      typeof data === 'object' &&
      'error' in data &&
      data.error &&
      typeof data.error === 'object'
        ? data.error
        : null
    const rawMessage = errorObj && 'message' in errorObj ? errorObj.message : null
    const message = typeof rawMessage === 'string' ? rawMessage.trim() : ''
    const details = errorObj && 'details' in errorObj ? errorObj.details : null
    if (
      details &&
      typeof details === 'object' &&
      'error_code' in details &&
      details.error_code === 'oauth_not_allowed_for_organization'
    ) {
      return CLAUDE_NO_SUBSCRIPTION_MESSAGE
    }
    if (res.status === 429) {
      // Keep specific account hold/suspension messages while using the localized fallback for generic throttles.
      if (message && !/\brate[- ]?limit|too many requests/i.test(message)) {
        return message
      }
      return 'Claude usage is rate limited right now.'
    }
    if (message) {
      return message
    }
  } catch {
    if (res.status === 429) {
      return 'Claude usage is rate limited right now.'
    }
  }
  return `OAuth API returned ${res.status}`
}
