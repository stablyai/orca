import { readRecord } from '../../app-server/codex-item-field-readers'
import {
  noteLost,
  recordChatResponseUsage
} from '../../../usage/agent-window/chat-response-usage-ledger'

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

// The thread's spend so far, as its last update said; a repeat of it is no new request.
const spentByThread = new Map<string, number>()
const MAX_THREADS = 256

/** Each request's usage (`tokenUsage.last`) for a bot turn's prompt cache numbers (#50919). Codex's
 *  input counts its cached tokens, as OpenAI reports them. A resume may restate a thread's last
 *  request, so a thread's first update counts only when it names the running turn. */
export function recordCodexResponseUsage(
  threadId: string,
  params: unknown,
  at: number,
  /** `idle`: no turn runs. `unclear`: one does, and the update does not name it. */
  turn: 'running' | 'idle' | 'unclear'
): void {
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
  if (seen === undefined ? spent === 0 || turn === 'idle' : spent <= seen) {
    return
  }
  // A thread whose whole spend is this request had none to restate.
  if (seen === undefined && turn === 'unclear' && spent !== count(last.totalTokens)) {
    noteLost(threadId, at)
    return
  }
  recordChatResponseUsage(threadId, at, {
    inputTokens: count(last.inputTokens),
    cacheReadInputTokens: count(last.cachedInputTokens),
    cacheCreationInputTokens: 0,
    outputTokens: count(last.outputTokens)
  })
}
