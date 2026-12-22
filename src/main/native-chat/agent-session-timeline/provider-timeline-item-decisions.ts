import { JOURNAL_RUNNING_PREVIEW_LIMITS } from '../agent-session-journal/item-lifecycle/journal-payload-bounds'
import { requiresTerminalSettlement } from '../agent-session-journal/item-lifecycle/journal-terminal-settlement'
import { estimateStructuredAgentSessionItemBytes } from '../agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import { unhandledProviderFrameJournalItem } from '../agent-session-wire/providers/unhandled-provider-frame'
import {
  providerTimelinePlacement,
  providerTimelineRequest,
  providerTimelineScopeItemIds
} from './provider-timeline-context'
import type {
  ProviderTimelineDecidedEvent,
  ProviderTimelineDecision,
  ProviderTimelineDecisionInput
} from './provider-timeline-decision'
import { providerKey, turnOf } from './provider-timeline-rows'
import type { ProviderTimelineOpenItem } from './provider-timeline-state'

/** A saved running call's input and output previews that `keepsSavedCall` merges in, at JSON's
 *  worst escaping (6 bytes a character), plus its image paths. */
const SAVED_CALL_BYTES = 12 * JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes + 64 * 1024

export function decideItem(
  input: ProviderTimelineDecisionInput,
  event: Extract<ProviderTimelineDecidedEvent, { type: 'item.open' | 'item.update' | 'item.close' }>
): ProviderTimelineDecision {
  const { state, context } = input
  const change =
    event.type === 'item.open' ? 'open' : event.type === 'item.update' ? 'update' : 'close'
  const row = context.rows.item('item', providerKey(event.item), event.join?.thread ?? null)
  const key = row.itemId
  const closed = state.closedItems.has(key)
  const scope = providerTimelinePlacement(context, state, event.join)
  const placed = turnOf(scope)
  if (
    closed &&
    (change === 'close' || (change === 'update' && requiresTerminalSettlement(event.body)))
  ) {
    return { dropped: 'item-settled' }
  }
  const obligation = change !== 'close' && requiresTerminalSettlement(event.body)
  const opened: ProviderTimelineOpenItem = { kind: 'item', turnItemId: placed }
  return {
    writes: [
      {
        reservedBytes:
          estimateStructuredAgentSessionItemBytes(row.identity, event.body) +
          (event.keepsSavedCall ? SAVED_CALL_BYTES : 0),
        lifecycle: change !== 'update',
        options: { ...event.producer, turnScope: scope },
        resolution: {
          kind:
            event.type === 'item.update' && event.lossWarning ? 'acp-loss-warning' : 'guarded-item',
          identity: row.identity,
          body: event.body,
          change,
          ...(event.keepsSavedCall ? { keepsSavedCall: true as const } : {}),
          scopeItemIds: providerTimelineScopeItemIds(context, event.join)
        },
        onResolved: (outcome) => {
          if (outcome.kind === 'dropped' && state.items.get(key) === opened) {
            state.close(key, placed)
          }
        }
      }
    ],
    ...(change === 'close' ? { closes: key } : {}),
    commit: (next) => {
      if (change === 'close') {
        next.close(key, placed)
      } else if (obligation) {
        next.closedItems.delete(key)
        next.items.set(key, opened)
      } else if (change === 'open' || !next.closedItems.has(key)) {
        next.closedItems.delete(key)
        next.items.delete(key)
      }
    }
  }
}

const requestKey = (request: string) => `request:${request}`

export function decideRequest(
  input: ProviderTimelineDecisionInput,
  event: Extract<ProviderTimelineDecidedEvent, { type: 'request.open' }>
): ProviderTimelineDecision {
  const { state, context } = input
  const key = requestKey(event.request)
  // The writer drops a duplicate while the earlier incarnation is pending; an answered one is reused.
  const previous = state.items.get(key)
  const scope = providerTimelinePlacement(context, state, event.join)
  const turn = turnOf(scope)
  const opened: ProviderTimelineOpenItem = {
    kind: 'request',
    request: event.request,
    turnItemId: turn,
    ...(event.outlivesTurn ? { outlivesTurn: true as const } : {})
  }
  return {
    writes: [
      {
        reservedBytes: estimateStructuredAgentSessionItemBytes(
          context.rows.widestRequest(event.request).identity,
          event.body
        ),
        lifecycle: true,
        options: { ...event.producer, turnScope: scope, lifecycle: true },
        resolution: {
          kind: 'request-open',
          request: providerTimelineRequest(context, event.request),
          body: event.body,
          turnItemId: turn,
          scopeItemIds: providerTimelineScopeItemIds(context, event.join),
          ...(event.outlivesTurn ? { outlivesTurn: true as const } : {})
        },
        onResolved: (outcome) => {
          // A kept agent replaying an already-pending request keeps its open card alive.
          if (outcome.kind === 'dropped' && outcome.reason !== 'request-pending') {
            if (state.items.get(key) === opened) {
              if (previous) {
                state.items.set(key, previous)
              } else {
                state.items.delete(key)
              }
            }
            event.onDropped?.()
          }
          // The producer answers by the saved row's id; bind it once the writer minted one.
          if (outcome.kind === 'committed' && outcome.itemId && event.bound) {
            event.bound(outcome.itemId)
          }
        }
      }
    ],
    commit: (next) => next.items.set(key, opened)
  }
}

/** The writer revises the newest incarnation only once it is answered. */
export function decideRequestSubject(
  input: ProviderTimelineDecisionInput,
  event: Extract<ProviderTimelineDecidedEvent, { type: 'request.subject' }>
): ProviderTimelineDecision {
  return {
    settle: {
      what: 'request-subject',
      resolution: {
        kind: 'request-subject',
        request: providerTimelineRequest(input.context, event.request),
        subject: event.subject
      }
    }
  }
}

/** The writer withdraws the newest incarnation only while it is still pending. */
export function decideWithdrawal(
  input: ProviderTimelineDecisionInput,
  event: Extract<ProviderTimelineDecidedEvent, { type: 'request.withdrawn' }>
): ProviderTimelineDecision {
  const key = requestKey(event.request)
  return {
    settle: {
      what: 'request-withdrawn',
      resolution: {
        kind: 'request-withdrawn',
        request: providerTimelineRequest(input.context, event.request),
        ...(event.cause ? { cause: event.cause } : {})
      }
    },
    commit: (next) => next.items.delete(key)
  }
}

export function decideFrame(
  input: ProviderTimelineDecisionInput,
  event: Extract<ProviderTimelineDecidedEvent, { type: 'provider.frame' }>
): ProviderTimelineDecision {
  const { state, context } = input
  const frame = unhandledProviderFrameJournalItem(context.agent, event.frameKind, event.payload)
  if (!frame) {
    return {}
  }
  const row = context.rows.item(
    'frame',
    context.rows.minted('f', input.serial()),
    event.join?.thread ?? null
  )
  return {
    writes: [
      {
        reservedBytes: estimateStructuredAgentSessionItemBytes(row.identity, frame.body),
        lifecycle: false,
        options: {
          ...event.producer,
          turnScope: providerTimelinePlacement(context, state, event.join)
        },
        resolution: {
          kind: 'literal',
          identity: row.identity,
          body: frame.body,
          scopeItemIds: providerTimelineScopeItemIds(context, event.join)
        }
      }
    ]
  }
}
