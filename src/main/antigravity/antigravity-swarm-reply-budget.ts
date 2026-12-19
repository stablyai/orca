// Transport byte-budget enforcement for Swarm snapshots, deltas, and backward message pages so
// paired-transport replies stay below the 4 MiB outbound limit.

import {
  REMOTE_RPC_MAX_CONTENT_BYTES,
  remoteRpcResultExceedsContentBudget
} from '../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import type {
  AntigravitySwarmStreamEvent,
  SwarmBoardMessage,
  SwarmSnapshot
} from '../../shared/antigravity-swarm/antigravity-swarm-types'

export type BoundedSwarmSubscriber = {
  tail?: number
  maxEventBytes: number
  etag?: string
  rosterKey?: string
  head?: number
  totalMessages?: number
  emit: (event: AntigravitySwarmStreamEvent) => void
  onOversize?: () => void
}

// Leave headroom for stream envelope fields (`type`, `etag`, `rosterKey`) and JSON framing.
export const SWARM_DEFAULT_REPLY_BUDGET_BYTES = Math.max(
  64 * 1024,
  REMOTE_RPC_MAX_CONTENT_BYTES - 16 * 1024
)

export function payloadFitsByteBudget(payload: unknown, maxBytes: number): boolean {
  return !remoteRpcResultExceedsContentBudget(payload, maxBytes)
}

function safeUtf16Prefix(text: string, maxUnits: number): string {
  if (maxUnits <= 0) {
    return ''
  }
  let end = Math.min(maxUnits, text.length)
  // Avoid splitting a UTF-16 surrogate pair.
  const lastCode = text.charCodeAt(end - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1
  }
  return text.slice(0, end)
}

/**
 * Truncates `msg.text` via binary search against actual JSON-serialized UTF-8 bytes so
 * escape-heavy text (quotes, newlines, control chars) always fits inside `maxSerializedBytes`.
 */
export function truncateOversizedMessage(
  msg: SwarmBoardMessage,
  maxSerializedBytes: number
): SwarmBoardMessage {
  if (Buffer.byteLength(JSON.stringify(msg), 'utf8') <= maxSerializedBytes) {
    return msg
  }
  const suffix = '…'
  const emptyCandidate: SwarmBoardMessage = { ...msg, text: suffix }
  if (Buffer.byteLength(JSON.stringify(emptyCandidate), 'utf8') > maxSerializedBytes) {
    return { ...msg, text: '' }
  }
  let lo = 0
  let hi = msg.text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    const candidateText = `${safeUtf16Prefix(msg.text, mid)}${suffix}`
    if (
      Buffer.byteLength(JSON.stringify({ ...msg, text: candidateText }), 'utf8') <=
      maxSerializedBytes
    ) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return { ...msg, text: `${safeUtf16Prefix(msg.text, lo)}${suffix}` }
}

/**
 * Selects a backward page ending at `before` bounded by BOTH `limit` count and the complete
 * serialized UTF-8 JSON reply budget `maxReplyBytes`, always making pagination progress.
 */
export function fitEarlierMessagesToBudget(
  all: readonly SwarmBoardMessage[],
  before: number,
  limit: number,
  maxReplyBytes: number,
  buildReply: (start: number, messages: SwarmBoardMessage[]) => unknown
): { start: number; messages: SwarmBoardMessage[]; fits: boolean } {
  const minStart = Math.max(0, before - limit)
  const emptyEnvelopeBytes = Buffer.byteLength(JSON.stringify(buildReply(before, [])), 'utf8')
  const itemsBudget = Math.max(128, maxReplyBytes - emptyEnvelopeBytes)
  let usedBytes = 0
  let start = before

  for (let i = before - 1; i >= minStart; i -= 1) {
    const itemBytes = Buffer.byteLength(JSON.stringify(all[i]), 'utf8') + (start < before ? 1 : 0)
    if (usedBytes + itemBytes > itemsBudget) {
      if (start === before) {
        const singleBudget = Math.max(
          128,
          maxReplyBytes - Buffer.byteLength(JSON.stringify(buildReply(i, [])), 'utf8')
        )
        const single = [truncateOversizedMessage(all[i], singleBudget)]
        return {
          start: i,
          messages: single,
          fits: payloadFitsByteBudget(buildReply(i, single), maxReplyBytes)
        }
      }
      break
    }
    usedBytes += itemBytes
    start = i
  }

  let messages = all.slice(start, before)
  // Final verification on the complete serialized reply (accounts for wider offset digits).
  while (
    messages.length > 1 &&
    !payloadFitsByteBudget(buildReply(start, messages), maxReplyBytes)
  ) {
    start += 1
    messages = all.slice(start, before)
  }
  if (messages.length === 1 && !payloadFitsByteBudget(buildReply(start, messages), maxReplyBytes)) {
    const singleBudget = Math.max(
      128,
      maxReplyBytes - Buffer.byteLength(JSON.stringify(buildReply(start, [])), 'utf8')
    )
    messages = [truncateOversizedMessage(messages[0], singleBudget)]
  }
  return {
    start,
    messages,
    fits: payloadFitsByteBudget(buildReply(start, messages), maxReplyBytes)
  }
}

/**
 * Trims oldest messages (and drops oversized `edges` if needed) until `wrapPayload(candidate)` fits
 * inside `maxBytes`. If even the newest single message exceeds the budget, retains a budget-checked
 * truncated version of that newest message so history pagination remains reachable.
 */
export function trimSnapshotMessagesToBudget(
  snapshot: SwarmSnapshot,
  allMessages: readonly SwarmBoardMessage[],
  initialOffset: number,
  maxBytes: number,
  wrapPayload: (candidate: SwarmSnapshot) => unknown
): { snapshot: SwarmSnapshot; fits: boolean } {
  const buildCandidate = (base: SwarmSnapshot, offset: number): SwarmSnapshot =>
    offset > 0
      ? { ...base, messages: allMessages.slice(offset), messagesOffset: offset }
      : { ...base, messages: allMessages.slice(), messagesOffset: 0 }

  const initial = buildCandidate(snapshot, initialOffset)
  if (payloadFitsByteBudget(wrapPayload(initial), maxBytes)) {
    return { snapshot: initial, fits: true }
  }

  const total = allMessages.length
  let base = snapshot
  if (!payloadFitsByteBudget(wrapPayload(buildCandidate(base, total)), maxBytes)) {
    if (base.edges.length > 0) {
      base = { ...base, edges: [] }
    }
    if (!payloadFitsByteBudget(wrapPayload(buildCandidate(base, total)), maxBytes)) {
      return { snapshot: buildCandidate(base, total), fits: false }
    }
  }

  let lo = initialOffset + 1
  let hi = total
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (payloadFitsByteBudget(wrapPayload(buildCandidate(base, mid)), maxBytes)) {
      hi = mid
    } else {
      lo = mid + 1
    }
  }

  if (lo === total && total > 0) {
    const emptyBytes = Buffer.byteLength(
      JSON.stringify(wrapPayload(buildCandidate(base, total))),
      'utf8'
    )
    const singleBudget = maxBytes - emptyBytes - 16
    if (singleBudget >= 128) {
      const truncatedNewest = truncateOversizedMessage(allMessages[total - 1], singleBudget)
      const withNewest: SwarmSnapshot = {
        ...base,
        messages: [truncatedNewest],
        messagesOffset: total - 1
      }
      if (payloadFitsByteBudget(wrapPayload(withNewest), maxBytes)) {
        return { snapshot: withNewest, fits: true }
      }
    }
  }

  return { snapshot: buildCandidate(base, lo), fits: true }
}

function resetSwarmSubscriberCursor(sub: BoundedSwarmSubscriber): void {
  sub.etag = undefined
  sub.rosterKey = undefined
  sub.head = undefined
  sub.totalMessages = undefined
}

/**
 * Emits a snapshot or delta event only when it fits within `sub.maxEventBytes`, advancing the
 * subscriber's cursor only after delivery succeeds and running `onOversize` even if emit throws.
 */
export function deliverBoundedSwarmEvent(
  sub: BoundedSwarmSubscriber,
  event: Extract<AntigravitySwarmStreamEvent, { type: 'snapshot' | 'delta' }>,
  head: number,
  totalMessages: number
): boolean {
  if (!payloadFitsByteBudget(event, sub.maxEventBytes)) {
    resetSwarmSubscriberCursor(sub)
    try {
      sub.emit({ type: 'error', reason: 'unavailable' })
    } catch {
      // Ignore notification failures so oversize teardown still runs.
    } finally {
      sub.onOversize?.()
    }
    return false
  }
  try {
    sub.emit(event)
  } catch {
    resetSwarmSubscriberCursor(sub)
    return false
  }
  sub.etag = event.etag
  sub.rosterKey = event.rosterKey
  sub.head = head
  sub.totalMessages = totalMessages
  return true
}
