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

const MESSAGES_REPLY_ENVELOPE_RESERVE_BYTES = 1024

export function payloadFitsByteBudget(payload: unknown, maxBytes: number): boolean {
  return !remoteRpcResultExceedsContentBudget(payload, maxBytes)
}

function truncateOversizedMessage(msg: SwarmBoardMessage, maxBytes: number): SwarmBoardMessage {
  const budget = Math.max(256, maxBytes - MESSAGES_REPLY_ENVELOPE_RESERVE_BYTES - 512)
  const suffix = '…'
  const truncatedText =
    Buffer.byteLength(msg.text, 'utf8') > budget
      ? `${Buffer.from(msg.text, 'utf8')
          .subarray(0, Math.max(0, budget - 4))
          .toString('utf8')}${suffix}`
      : msg.text
  return { ...msg, text: truncatedText }
}

/**
 * Selects a backward page ending at `before` bounded by BOTH `limit` count and `maxReplyBytes`
 * UTF-8 JSON size, always making forward pagination progress.
 */
export function fitEarlierMessagesToBudget(
  all: readonly SwarmBoardMessage[],
  before: number,
  limit: number,
  maxReplyBytes: number
): { start: number; messages: SwarmBoardMessage[] } {
  const minStart = Math.max(0, before - limit)
  const budget = Math.max(MESSAGES_REPLY_ENVELOPE_RESERVE_BYTES + 256, maxReplyBytes)
  let usedBytes = MESSAGES_REPLY_ENVELOPE_RESERVE_BYTES
  let start = before

  for (let i = before - 1; i >= minStart; i -= 1) {
    const itemBytes = Buffer.byteLength(JSON.stringify(all[i]), 'utf8') + 1
    if (usedBytes + itemBytes > budget) {
      if (start === before) {
        return { start: i, messages: [truncateOversizedMessage(all[i], budget)] }
      }
      break
    }
    usedBytes += itemBytes
    start = i
  }

  return { start, messages: all.slice(start, before) }
}

/**
 * Trims oldest messages from `snapshot` (advancing `messagesOffset`) via binary search until
 * `wrapPayload(trimmed)` fits inside `maxBytes`. Returns `fits: false` if even 0 messages exceed it.
 */
export function trimSnapshotMessagesToBudget(
  snapshot: SwarmSnapshot,
  allMessages: readonly SwarmBoardMessage[],
  initialOffset: number,
  maxBytes: number,
  wrapPayload: (candidate: SwarmSnapshot) => unknown
): { snapshot: SwarmSnapshot; fits: boolean } {
  const buildCandidate = (offset: number): SwarmSnapshot =>
    offset > 0
      ? { ...snapshot, messages: allMessages.slice(offset), messagesOffset: offset }
      : { ...snapshot, messages: allMessages.slice(), messagesOffset: 0 }

  const initial = buildCandidate(initialOffset)
  if (payloadFitsByteBudget(wrapPayload(initial), maxBytes)) {
    return { snapshot: initial, fits: true }
  }

  const total = allMessages.length
  const emptyCandidate = buildCandidate(total)
  if (!payloadFitsByteBudget(wrapPayload(emptyCandidate), maxBytes)) {
    return { snapshot: emptyCandidate, fits: false }
  }

  // Binary search for the smallest offset in [initialOffset + 1, total] that fits.
  let lo = initialOffset + 1
  let hi = total
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (payloadFitsByteBudget(wrapPayload(buildCandidate(mid)), maxBytes)) {
      hi = mid
    } else {
      lo = mid + 1
    }
  }
  return { snapshot: buildCandidate(lo), fits: true }
}

function resetSwarmSubscriberCursor(sub: BoundedSwarmSubscriber): void {
  sub.etag = undefined
  sub.rosterKey = undefined
  sub.head = undefined
  sub.totalMessages = undefined
}

/**
 * Emits a snapshot or delta event only when it fits within `sub.maxEventBytes`, advancing the
 * subscriber's cursor only after delivery succeeds.
 */
export function deliverBoundedSwarmEvent(
  sub: BoundedSwarmSubscriber,
  event: Extract<AntigravitySwarmStreamEvent, { type: 'snapshot' | 'delta' }>,
  head: number,
  totalMessages: number
): boolean {
  if (!payloadFitsByteBudget(event, sub.maxEventBytes)) {
    resetSwarmSubscriberCursor(sub)
    sub.emit({ type: 'error', reason: 'unavailable' })
    sub.onOversize?.()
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
