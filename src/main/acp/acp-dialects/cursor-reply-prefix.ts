import { isCursorIncludedQuotaFailure } from '../../../shared/cursor-accounts/cursor-consumption'
import type { AcpDialectNotification } from './acp-dialect'
import { acpReplyChunkText } from './acp-reply-notice-failure'

const prefixes = new Map<string, string>()
const PREFIX_LIMIT = 240
let activeReplySession: string | null = null

/** The translator's own session, which is not the id inside the agent's payload. */
export function withCursorReplySession<T>(sessionId: string, run: () => T): T {
  const previous = activeReplySession
  activeReplySession = sessionId
  try {
    return run()
  } finally {
    activeReplySession = previous
  }
}

function remember(sessionId: string, text: string): void {
  prefixes.delete(sessionId)
  prefixes.set(sessionId, text)
  if (prefixes.size <= 64) {
    return
  }
  const oldest = prefixes.keys().next().value
  if (oldest !== undefined) {
    prefixes.delete(oldest)
  }
}

/** A new turn must not inherit the previous reply's opening words. */
export function beginCursorReply(sessionId: string): void {
  prefixes.delete(sessionId)
}

/**
 * cursor-agent can split "You have hit your usage limit" across chunks.
 * The prefix is the reply so far, so a later chunk that only starts the sentence does not match.
 */
export function cursorQuotaReplyFailure(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  const chunk = acpReplyChunkText(method, params)
  if (!chunk) {
    return undefined
  }
  const sessionId = activeReplySession ?? ''
  const prior = prefixes.get(sessionId) ?? ''
  const prefix = prior.length >= PREFIX_LIMIT ? prior : (prior + chunk).slice(0, PREFIX_LIMIT)
  remember(sessionId, prefix)
  if (!isCursorIncludedQuotaFailure(prefix)) {
    return undefined
  }
  const notice = prefix.trim()
  return {
    disposition: 'map',
    failure: { stopReason: 'rate_limit', failureDetail: notice }
  }
}
