import { BrowserError } from '../../browser-error'
import { FOCUS_GUARD_UNAVAILABLE, USER_COMPOSING } from '../../cdp/input/agent-input-focus-refusals'
import { isAgentBrowserStaleRefError } from '../protocol/agent-browser-batch-command'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'

// Stale refs need a distinct code so agents can retry with a fresh snapshot.
export function classifyErrorCode(message: string): string {
  if (isAgentBrowserStaleRefError(message)) {
    return 'browser_stale_ref'
  }
  const input = /^CDP error \(Input\.\w+\): /.exec(message)
  if (input) {
    const refusal = message.slice(input[0].length)
    if (refusal === USER_COMPOSING.message) {
      return USER_COMPOSING.code
    }
    if (refusal.startsWith(`${FOCUS_GUARD_UNAVAILABLE.message} (`) && refusal.endsWith(')')) {
      return FOCUS_GUARD_UNAVAILABLE.code
    }
  }
  return 'browser_error'
}

export function isTabClosedTransportError(message: string): boolean {
  return /session destroyed while command|session destroyed while commands|connection refused|cdp discovery methods failed|websocket connect failed/i.test(
    message
  )
}

/** agent-browser's handshake error when Orca's CDP proxy refuses its endpoint (wrong or missing token). */
export function isCdpProxyRejectedError(message: string): boolean {
  return /websocket connect failed\b.*\b40[34]\b/i.test(message)
}

function pageUnavailableMessageForSession(sessionName: string): string {
  const prefix = ORCA_TAB_SESSION_PREFIX
  const browserPageId = sessionName.startsWith(prefix) ? sessionName.slice(prefix.length) : null
  return browserPageId
    ? `Browser page ${browserPageId} is no longer available`
    : 'Browser tab is no longer available'
}

export function pageUnavailableError(sessionName: string): BrowserError {
  return new BrowserError('browser_tab_not_found', pageUnavailableMessageForSession(sessionName))
}
