import { isRootClaudeFrame } from '../turns/claude-turn-opening'
/** Claude refreshes a rejected login before its second attempt, and on a dead login it gives up
 *  itself after that attempt (`authentication_failed`, about 2 s). A 401 still retried at a
 *  third attempt is the blind retry loop, which never clears. */
const CLAUDE_BLIND_AUTH_RETRY_ATTEMPT = 3

/** A root api_retry for a credential no retry will fix: a 403 denial, or a first-party 401 past
 *  Claude's OAuth refresh. Custom-endpoint/external-auth 401s are not interrupted so transient
 *  gateway errors can recover and permanent ones surface their upstream response body. */
export function claudeAuthRetryStatus(
  message: Record<string, unknown>,
  options?: { externalAuth?: boolean }
): 401 | 403 | null {
  if (message.type !== 'system' || message.subtype !== 'api_retry' || !isRootClaudeFrame(message)) {
    return null
  }
  if (message.error_status === 403) {
    return 403
  }
  if (options?.externalAuth) {
    return null
  }
  const attempt = typeof message.attempt === 'number' ? message.attempt : 0
  return message.error_status === 401 && attempt >= CLAUDE_BLIND_AUTH_RETRY_ATTEMPT ? 401 : null
}
