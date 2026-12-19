import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { PiRpcPromptDelivery } from './prompts/rpc-prompt-delivery'
import type { PiRpcTurnDeps } from './rpc-session-contracts'

type IdleRowDeps = Pick<PiRpcTurnDeps, 'lane' | 'showsIdleRow' | 'claimHistory'>
export type PiRpcNoticeTurns = {
  readonly working: boolean
  readonly delivery: Pick<PiRpcPromptDelivery, 'hold'>
}

/** Rows Pi sent outside a turn: they join the prompt Pi is still answering, else show now. */
export function placePiRpcIdleRows(
  events: readonly ProviderTimelineEvent[],
  delivery: Pick<PiRpcPromptDelivery, 'hold'>,
  show: (events: readonly ProviderTimelineEvent[]) => void
): void {
  // Sent outside a turn, a row keeps the thread placement it had then, even written after the opener.
  const placed = events.map((event) => ({ ...event, join: { scope: AGENT_JOURNAL_THREAD_SCOPE } }))
  if (placed.length > 0 && !delivery.hold(placed)) {
    show(placed)
  }
}

/** Pi notify output is not Pi history: placed like an extension message, shown without a claim. */
export function placePiRpcNotice(
  events: readonly ProviderTimelineEvent[],
  turns: PiRpcNoticeTurns,
  lane: Pick<JsonlRpcTimelineLane, 'apply'>
): void {
  if (turns.working) {
    lane.apply(events)
  } else {
    placePiRpcIdleRows(events, turns.delivery, (rows) => lane.apply(rows))
  }
}

/** No turn end claims Pi's history past a row written outside a turn, so showing one claims now;
 *  unclaimed, the next open would import it again. */
export function showPiRpcIdleRows(
  events: readonly ProviderTimelineEvent[],
  deps: IdleRowDeps
): void {
  if (events.length > 0 && deps.showsIdleRow()) {
    deps.lane.apply(events)
    deps.claimHistory?.()
  }
}
