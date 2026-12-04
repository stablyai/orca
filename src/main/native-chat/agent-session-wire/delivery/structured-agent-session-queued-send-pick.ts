import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { stageQueuedStructuredAgentSessionTarget } from '../operations/structured-agent-session-queued-target-commit'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'

/** Whether a manual Send must switch agents first, exactly as the queue would at dispatch. */
export function queuedCardPicksOtherAgent(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow
): boolean {
  return Boolean(
    row.targetSelection &&
    record &&
    row.targetSelection.agent !== record.provider &&
    (context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())
  )
}

/** A manual Send that can't hand over now stays a card. Work that can't take input yet (starting,
 *  stopping, a different Codex choice) gets it as a steer; a card picked for another agent never
 *  steers, and switches once the turn ends. */
export async function queuedSendWaits(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow,
  picksOtherAgent: boolean
): Promise<boolean> {
  const busy = work.activeTurnId() !== null || work.queueState().owedEnteredSubmissions.length > 0
  if (picksOtherAgent) {
    return busy || record?.pendingProviderSwitch !== undefined
  }
  return (
    busy &&
    !canSteerStructuredQueuedMessage(
      {
        record,
        work,
        child: context.sessions.get(sessionId)?.child,
        stopping: await context.readStopping(sessionId),
        adapter: context.deps.adapter
      },
      row
    )
  )
}

/** Stage the pick before its hand-off exists, so delivery only ever sees that send with its switch.
 *  Returns why it couldn't, leaving the card untouched. */
export async function stageQueuedSendPick(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  row: QueuedMessageRow,
  submissionId: string
): Promise<string | null> {
  if (!row.targetSelection) {
    return null
  }
  try {
    await stageQueuedStructuredAgentSessionTarget(
      context,
      sessionId,
      row.targetSelection,
      submissionId,
      () => false
    )
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
