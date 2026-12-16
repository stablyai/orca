import { readRecord } from '../../app-server/codex-item-field-readers'
import { recordChatResponseUsage } from '../../../usage/agent-window/chat-response-usage-ledger'

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

// The thread's spend so far, as its last update said; a repeat of it is no new request.
const spentByThread = new Map<string, number>()
const MAX_THREADS = 256

/** Each request's usage (`tokenUsage.last`) for a bot turn's prompt cache numbers (#50919). Codex's
 *  input counts its cached tokens, as OpenAI reports them. A thread first seen after a restart
 *  counts from its next request: a resume may restate its last one. */
export function recordCodexResponseUsage(threadId: string, params: unknown, at: number): void {
  const usage = readRecord(readRecord(params).tokenUsage)
  const last = readRecord(usage.last)
  const spent = count(readRecord(usage.total).totalTokens)
  const seen = spentByThread.get(threadId)
  spentByThread.delete(threadId)
  spentByThread.set(threadId, spent)
  if (spentByThread.size > MAX_THREADS) {
    const oldest = spentByThread.keys().next().value
    if (oldest !== undefined) {
      spentByThread.delete(oldest)
    }
  }
  const newRequest =
    seen === undefined ? spent > 0 && spent === count(last.totalTokens) : spent > seen
  if (!newRequest) {
    return
  }
  recordChatResponseUsage(threadId, at, {
    inputTokens: count(last.inputTokens),
    cacheReadInputTokens: count(last.cachedInputTokens),
    cacheCreationInputTokens: 0,
    outputTokens: count(last.outputTokens)
  })
}
