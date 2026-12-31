// Per-response token usage some agents report only live, on their chat stream (Grok's
// response_completed), kept in memory so a run or a worker's Dispatch can sum its window.
import type { AgentSessionContextUsed } from '#shared/agent-session/conversation-context/agent-session-context-usage'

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
// The newest loss whose session's own mark was itself dropped: any window reaching back to it is short.
let forgottenLossThrough = -Infinity

/** Marks a session short through `at`: a window reaching back to it is incomplete. */
export function noteLost(providerSessionId: string, at: number): void {
  const previous = lostThrough.get(providerSessionId) ?? at
  lostThrough.delete(providerSessionId)
  lostThrough.set(providerSessionId, Math.max(at, previous))
  if (lostThrough.size > MAX_SESSIONS * 16) {
    const oldest = lostThrough.keys().next().value
    if (oldest !== undefined) {
      forgottenLossThrough = Math.max(forgottenLossThrough, lostThrough.get(oldest) ?? -Infinity)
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
      // Clocks can step back, so the newest loss is the greatest stamp, not the last one.
      const lost = ledgers.get(oldest) ?? []
      noteLost(
        oldest,
        lost.reduce((newest, entry) => Math.max(newest, entry.at), -Infinity)
      )
      ledgers.delete(oldest)
    }
  }
}

/** Sets the session's newest response's output to its final count, which some providers report
 *  only when the response ends; its prompt side and time stay as recorded. */
export function finishChatResponseOutput(providerSessionId: string, outputTokens: number): void {
  const newest = ledgers.get(providerSessionId)?.at(-1)
  if (newest) {
    newest.outputTokens = outputTokens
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
    complete:
      forgottenLossThrough < from &&
      providerSessionIds.every((id) => (lostThrough.get(id) ?? -Infinity) < from),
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
