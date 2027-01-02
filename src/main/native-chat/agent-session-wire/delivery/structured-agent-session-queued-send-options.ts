import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { withChatModel } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { filterSupportedSwitchOptions } from '../operations/structured-agent-session-provider-handoff'

/** A manual Send's options: a pick's own, filtered for its agent, when Send switches to it;
 *  otherwise the card's turn options, as the queue reads them. A returned card's Retry takes the
 *  session's model and effort. */
export function queuedSendOptions(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksOtherAgent: boolean,
  picksApply: boolean
): Record<string, string> | undefined {
  if (picksOtherAgent && row.targetSelection) {
    return filterSupportedSwitchOptions(
      context.deps.agents,
      row.targetSelection.agent,
      row.targetSelection.options
    )
  }
  // Main's one reader for a card's turn options (#56454), as claim and steer use it.
  const base = queuedCardTurnOptions(row, picksApply, record ?? undefined)
  const session = record?.options
  const followsSession =
    row.state === 'returned' &&
    (Boolean(session?.model) ||
      readAgentSessionFailureFact(row.returnedRejection)?.kind === 'modelUnavailable')
  if (!followsSession && !(row.state === 'returned' && base?.contextWindow)) {
    return base
  }
  // A refused size is corrected in the chat, even in one that never names its model.
  const { contextWindow: _refused, ...own } = base ?? {}
  const next = followsSession
    ? withChatModel(base, session)
    : { ...own, ...(session?.contextWindow ? { contextWindow: session.contextWindow } : {}) }
  return Object.keys(next).length > 0 ? next : undefined
}
