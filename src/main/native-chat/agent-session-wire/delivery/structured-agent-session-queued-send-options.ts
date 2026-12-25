import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { filterSupportedSwitchOptions } from '../operations/structured-agent-session-provider-handoff'

/** A manual Send's options: a pick's own, filtered for its agent, when Send switches to it;
 *  otherwise the card's turn options, as the queue reads them. A returned card's Retry takes the
 *  session's model and effort together, since a stale effort may not fit the new model. */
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
  if (!followsSession) {
    return base
  }
  const { model: _model, effort: _effort, ...rest } = base ?? {}
  const next: Record<string, string> = {
    ...rest,
    ...(session?.model ? { model: session.model } : {}),
    ...(session?.effort ? { effort: session.effort } : {})
  }
  return Object.keys(next).length > 0 ? next : undefined
}
