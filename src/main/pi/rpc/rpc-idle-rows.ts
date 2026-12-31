import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { PiRpcPromptDelivery } from './prompts/rpc-prompt-delivery'
import { isPiRpcExtensionErrorNotice } from './rpc-messages'
import type { PiRpcTurnDeps } from './rpc-session-contracts'

type IdleRowDeps = Pick<PiRpcTurnDeps, 'lane' | 'showsIdleRow' | 'claimHistory'>

/** Rows of an extension message Pi sent outside a turn: they join the prompt Pi is still answering, else show now. */
export function placePiRpcIdleRows(
  events: readonly ProviderTimelineEvent[],
  delivery: Pick<PiRpcPromptDelivery, 'hold'>,
  deps: IdleRowDeps
): void {
  // Sent outside a turn, a row keeps the thread placement it had then, even written after the opener.
  const placed = events.map((event) => ({ ...event, join: { scope: AGENT_JOURNAL_THREAD_SCOPE } }))
  if (placed.length > 0 && !delivery.hold(placed)) {
    showPiRpcIdleRows(placed, deps)
  }
}

/** No turn end claims Pi's history past a row written outside a turn, so showing one claims now;
 *  unclaimed, the next open would import it again. Extension errors are never in that history. */
export function showPiRpcIdleRows(
  events: readonly ProviderTimelineEvent[],
  deps: IdleRowDeps
): void {
  const shown = deps.showsIdleRow() ? events : events.filter(isPiRpcExtensionErrorNotice)
  if (shown.length > 0) {
    deps.lane.apply(shown)
    deps.claimHistory?.()
  }
}
