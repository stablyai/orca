import { isCursorIncludedQuotaFailure } from '../../../shared/cursor-accounts/cursor-consumption'
import type { AcpDialectNotification } from './acp-dialect'
import { acpReplyChunkText } from './acp-reply-notice-failure'

type ReplyPrefix = { text: string; openedAway: boolean }

const prefixes = new Map<string, ReplyPrefix>()
const PREFIX_LIMIT = 240
// Openings of CURSOR_INCLUDED_QUOTA_NOTICE. A later chunk must not become the opening.
const QUOTA_OPENINGS = [
  "you've hit your usage limit",
  "you've reached your usage limit",
  "you've exceeded your usage limit",
  'you have hit your usage limit',
  'you have reached your usage limit',
  'you have exceeded your usage limit',
  'usage limit exceeded',
  'rate limit exceeded'
]
let activeReplySession: string | null = null

/** The translator's own session, which is not the id inside the agent's payload. */
export function withCursorReplySession<T>(sessionId: string | null, run: () => T): T {
  const previous = activeReplySession
  activeReplySession = sessionId
  try {
    return run()
  } finally {
    activeReplySession = previous
  }
}

function openingSettled(text: string): boolean {
  const trimmed = text.trimStart().toLowerCase()
  return trimmed.length > 0 && QUOTA_OPENINGS.every((opening) => !opening.startsWith(trimmed))
}

function remember(sessionId: string, text: string, openedAway: boolean): void {
  prefixes.delete(sessionId)
  prefixes.set(sessionId, { text: openedAway ? '' : text, openedAway })
  let spare = prefixes.size - 64
  if (spare <= 0) {
    return
  }
  for (const [id, entry] of prefixes) {
    if (spare <= 0) {
      break
    }
    if (id === sessionId || (!entry.openedAway && !openingSettled(entry.text))) {
      continue
    }
    if (!entry.openedAway) {
      prefixes.set(id, { text: '', openedAway: true })
    }
    spare -= 1
  }
}

/** A disposed translator no longer classifies this chat's reply. */
export function forgetCursorReplyPrefix(sessionId: string): void {
  prefixes.delete(sessionId)
}

/** A new turn must not inherit the previous reply's opening words. */
export function beginCursorReply(sessionId: string): void {
  prefixes.delete(sessionId)
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

function replayed(params: unknown): boolean {
  const meta = record(record(params)?._meta)
  return meta?.isReplay === true
}

/**
 * cursor-agent can split "You have hit your usage limit" across chunks.
 * The prefix is the reply so far, so a later chunk that only starts the sentence does not match.
 */
export function cursorQuotaReplyFailure(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  const sessionId = activeReplySession
  const payloadSession = record(params)?.sessionId
  if (
    sessionId === null ||
    replayed(params) ||
    (typeof payloadSession === 'string' && payloadSession !== sessionId)
  ) {
    return undefined
  }
  const chunk = acpReplyChunkText(method, params)
  if (!chunk) {
    return undefined
  }
  const state = prefixes.get(sessionId)
  if (state?.openedAway) {
    return undefined
  }
  const prior = state?.text ?? ''
  const prefix = prior.length >= PREFIX_LIMIT ? prior : (prior + chunk).slice(0, PREFIX_LIMIT)
  const failure = isCursorIncludedQuotaFailure(prefix)
  remember(sessionId, prefix, !failure && openingSettled(prefix))
  if (!failure) {
    return undefined
  }
  const notice = prefix.trim()
  return {
    disposition: 'map',
    failure: { stopReason: 'rate_limit', failureDetail: notice }
  }
}

export function resetCursorReplyPrefixesForTests(): void {
  prefixes.clear()
  activeReplySession = null
}
