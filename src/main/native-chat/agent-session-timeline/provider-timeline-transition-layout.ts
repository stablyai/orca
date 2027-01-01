import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import {
  providerTimelineSettlementId,
  type ProviderTimelineContext
} from './provider-timeline-context'
import type {
  ProviderTimelineDecidedEvent,
  ProviderTimelineDecision
} from './provider-timeline-decision'
import type { ProviderTimelinePlan } from './provider-timeline-plan'
import { turnOf } from './provider-timeline-rows'
import type { ProviderTimelineState } from './provider-timeline-state'
import type { ProviderTimelineStream } from './provider-timeline-text-stream'
import type { ProviderTimelineTextStreams } from './provider-timeline-text-streams'

/** Pace admission; the writer chooses actual settlement mutations. */
const SETTLEMENT_RESERVED_BYTES = 64 * 1024

/** Flush preceding text; separate anonymous messages by producer and release streams at their own boundaries. */
export function planProviderTimelineBarrier(
  input: {
    streams: ProviderTimelineTextStreams
    state: ProviderTimelineState
  },
  plan: ProviderTimelinePlan,
  event: ProviderTimelineDecidedEvent,
  decision: ProviderTimelineDecision
): void {
  const { streams, state } = input
  if (event.type === 'context.usage') {
    return
  }
  // Full snapshots supersede deltas for the same row; do not flush stale text.
  const replaced = decision.closes ? streams.get(decision.closes) : undefined
  if (event.type === 'session.ended') {
    streams.planFlush(plan, replaced, () => true)
    streams.planRelease(plan, () => true)
    return
  }
  if (event.type === 'turn.end' || event.type === 'turn.open' || event.type === 'turn.settled') {
    const ending =
      decision.ends?.turnItemId ?? (event.type === 'turn.open' ? state.open?.itemId : undefined)
    const current = event.type === 'turn.open' || decision.ends?.current === true
    const release = (stream: ProviderTimelineStream) =>
      (current && !stream.named && stream.producer?.agentId === undefined) ||
      (ending !== undefined && turnOf(stream.scope) === ending)
    const closing =
      event.type === 'turn.settled'
        ? (stream: ProviderTimelineStream) =>
            release(stream) && turnOf(stream.scope) !== event.turn.itemId
        : release
    streams.planFlush(plan, replaced, closing)
    if (replaced) {
      streams.planRelease(plan, (stream) => stream === replaced)
    }
    if (event.type === 'turn.settled') {
      streams.planStop(plan, event.turn.itemId)
    } else if (event.type === 'turn.open') {
      streams.planBoundary(plan, null)
    } else if (ending !== undefined) {
      streams.planBoundary(plan, ending)
    }
    streams.planRelease(plan, release)
    return
  }
  const keepsOpenText =
    event.type === 'input.accepted' ||
    event.type === 'request.withdrawn' ||
    event.type === 'request.subject' ||
    (event.type === 'provider.frame' && event.keepsOpenText === true) ||
    (event.type === 'item.update' &&
      (event.keepsOpenText ||
        (event.body.kind === 'message' &&
          event.body.role === 'system' &&
          event.body.blocks.some(isBackgroundTaskBlock))))
  const release = !keepsOpenText
    ? (() => {
        const agentId = 'producer' in event ? event.producer?.agentId : undefined
        return (stream: ProviderTimelineStream) =>
          !stream.named && stream.producer?.agentId === agentId
      })()
    : undefined
  streams.planFlush(plan, replaced, release)
  if (replaced) {
    streams.planRelease(plan, (stream) => stream === replaced)
  }
  if (release) {
    streams.planRelease(plan, release)
  }
}

export function planProviderTimelineWrites(
  context: ProviderTimelineContext,
  plan: ProviderTimelinePlan,
  decision: ProviderTimelineDecision,
  serial: () => number
): void {
  const { settle } = decision
  if (settle) {
    plan.settlement({
      settlementId: providerTimelineSettlementId(context, serial(), settle.what),
      reservedBytes: SETTLEMENT_RESERVED_BYTES,
      recovered: settle.recovered,
      resolution: settle.resolution
    })
  }
  for (const write of decision.writes ?? []) {
    plan.item(
      {
        reservedBytes: write.reservedBytes,
        resolution: write.resolution,
        options: write.options
      },
      write.lifecycle,
      write.onResolved
    )
  }
}
