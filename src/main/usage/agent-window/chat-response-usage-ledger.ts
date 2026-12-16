// Per-response token usage some agents report only live, on their chat stream (Grok's
// response_completed), kept in memory so a run or a worker's Dispatch can sum its window.
import type { AgentSessionContextUsed } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'

export type ChatResponseUsage = {
  /** Uncached input. */
  inputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  outputTokens: number
}

type Entry = ChatResponseUsage & { at: number }

const MAX_SESSIONS = 256
const MAX_RESPONSES_PER_SESSION = 4_096
// Keyed by the provider's session id; the oldest sessions drop first.
const ledgers = new Map<string, Entry[]>()

// The newest response time each session lost to the limits below; a window reaching back to it is short.
const lostThrough = new Map<string, number>()

function noteLost(providerSessionId: string, at: number): void {
  lostThrough.delete(providerSessionId)
  lostThrough.set(providerSessionId, Math.max(at, lostThrough.get(providerSessionId) ?? at))
  if (lostThrough.size > MAX_SESSIONS * 16) {
    const oldest = lostThrough.keys().next().value
    if (oldest !== undefined) {
      lostThrough.delete(oldest)
    }
  }
}

/** The ledger holds no response from before this process started. */
export const CHAT_RESPONSE_LEDGER_STARTED_AT = Date.now()

export function recordChatResponseUsage(
  providerSessionId: string,
  at: number,
  usage: ChatResponseUsage
): void {
  const entries = ledgers.get(providerSessionId) ?? []
  ledgers.delete(providerSessionId)
  entries.push({ ...usage, at })
  if (entries.length > MAX_RESPONSES_PER_SESSION) {
    const dropped = entries.shift()
    if (dropped) {
      noteLost(providerSessionId, dropped.at)
    }
  }
  ledgers.set(providerSessionId, entries)
  if (ledgers.size > MAX_SESSIONS) {
    const oldest = ledgers.keys().next().value
    if (oldest !== undefined) {
      noteLost(oldest, ledgers.get(oldest)?.at(-1)?.at ?? Date.now())
      ledgers.delete(oldest)
    }
  }
}

/** Every response of these sessions from `from` through `to`; zero responses when none was seen.
 *  `complete` is false when the ledger dropped a response of theirs at or after `from`. */
export function sumChatResponseUsage(
  providerSessionIds: readonly string[],
  from: number,
  to: number
): ChatResponseUsage & { responses: number; complete: boolean } {
  const sum = {
    responses: 0,
    complete: providerSessionIds.every((id) => (lostThrough.get(id) ?? -Infinity) < from),
    inputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0
  }
  for (const id of new Set(providerSessionIds)) {
    for (const entry of ledgers.get(id) ?? []) {
      if (entry.at >= from && entry.at <= to) {
        sum.responses += 1
        sum.inputTokens += entry.inputTokens
        sum.cacheReadInputTokens += entry.cacheReadInputTokens
        sum.cacheCreationInputTokens += entry.cacheCreationInputTokens
        sum.outputTokens += entry.outputTokens
      }
    }
  }
  return sum
}

/** Records a response's usage when the agent bills it per response. */
export function recordBilledChatResponseUsage(
  providerSessionId: string | undefined,
  at: number,
  billed: AgentSessionContextUsed | undefined
): void {
  if (billed?.kind === 'estimate' && providerSessionId) {
    recordChatResponseUsage(providerSessionId, at, billed.usage)
  }
}
