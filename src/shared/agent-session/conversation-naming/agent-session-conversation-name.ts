// Normalize provider names at the write boundary so newlines, bidi overrides and unbounded text never enter the record.

import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/** Well past any provider's own cap, short enough that a pasted essay cannot enter the record. */
export const AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH = 200

/** Collapse whitespace, controls and Cf characters except U+200C/U+200D, needed by Persian, Hindi and joined emoji. Cf subtraction covers future Unicode additions; stripping tag characters degrades England/Scotland/Wales flags. Keep meaningful Braille/Hangul fillers (U+2800/U+3164/U+115F), accepting blank-looking names made solely of them. */
const UNRENDERABLE_RUN = /(?:[\s\p{Cc}\p{Zl}\p{Zp}]|(?![\u200C\u200D])\p{Cf})+/gu

/** Joiners survive normalization but alone, or with collapsed spaces, still form a blank label. */
const BLANK_ONLY = /^[\s\u200C\u200D]+$/u

/** With u, match only unpaired surrogates (rendered as U+FFFD), preserving both halves of astral characters. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu

/** A cut inside an emoji sequence strands the joiner that attached it. */
const TRAILING_DANGLE = /[\s\u200C\u200D]+$/u

export function normalizeAgentSessionConversationName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  // Surrogates first, so the gap one leaves collapses with the run around it.
  const collapsed = value.replace(LONE_SURROGATE, '').replace(UNRENDERABLE_RUN, ' ').trim()
  if (!collapsed || BLANK_ONLY.test(collapsed)) {
    return null
  }
  if (collapsed.length <= AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH) {
    return collapsed
  }
  // Cut at a character boundary to avoid a stranded high surrogate rendered as U+FFFD.
  const truncated = sliceAtCodeUnitLimit(
    collapsed,
    AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH
  ).replace(TRAILING_DANGLE, '')
  return truncated || null
}

/** agy surfaces cold-start failures as standalone "\u26a0 ..." chunks (see antigravity-executor-error). When chat naming runs through the same failing agent, that banner is its whole output; truncated to title length it must never persist as a conversation name (#82066). Match the banner head only, since clipping can cut the message mid-phrase. Automatic naming paths reject these; a name the user typed themselves is unaffected. */
const PROVIDER_ERROR_BANNER =
  /^\u26a0\s*(?:agent executor error|failed to construct executor|request failed(?: \(code [45]\d{2}\)| with status [45]\d{2}| with empty body \(code [45]\d{2}\))|[A-Z_]+ \(code (?:[45]\d{2}|[1-9]|1[0-6])\)|There was a network issue connecting to the server)(?::|\s|$)/

export function isProviderErrorBannerConversationName(value: string): boolean {
  return PROVIDER_ERROR_BANNER.test(value.trim())
}

export function isAgentSessionConversationName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH &&
    normalizeAgentSessionConversationName(value) === value
  )
}

const MAX_PROVIDER_SESSION_ID_LENGTH = 512

/** Provider-reported title scoped to the provider session that emitted it. */
export type AgentSessionProviderConversationTitle = {
  providerSessionId: string
  title: string
}

export function isAgentSessionProviderConversationTitle(
  value: unknown
): value is AgentSessionProviderConversationTitle {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'providerSessionId' in value &&
    typeof value.providerSessionId === 'string' &&
    value.providerSessionId.length > 0 &&
    value.providerSessionId.length <= MAX_PROVIDER_SESSION_ID_LENGTH &&
    'title' in value &&
    isAgentSessionConversationName(value.title)
  )
}

export function hasValidOptionalConversationNamingFields(record: Record<string, unknown>): boolean {
  return (
    (record.conversationName === undefined ||
      isAgentSessionConversationName(record.conversationName)) &&
    (record.conversationNameSource === undefined || record.conversationNameSource === 'user') &&
    (record.providerConversationTitle === undefined ||
      isAgentSessionProviderConversationTitle(record.providerConversationTitle))
  )
}
