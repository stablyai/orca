import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { stageQueuedStructuredAgentSessionTarget } from '../operations/structured-agent-session-queued-target-commit'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { queuedCardOptionsSupersededByProviderSwitch } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import { filterSupportedSwitchOptions } from '../operations/structured-agent-session-provider-handoff'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'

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

/** Why a manual Send of a pick can't go: a caller that can't use the picked agent, or a returned
 *  card the queue won't pick up after the running turn. */
export function queuedSendPickRefusal(
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
): string | null {
  const agent = row.targetSelection?.agent
  if (agent && caller.readsAgent?.(agent) === false) {
    return `This device can't use ${agent}. Send this message from a device that can.`
  }
  const busy = work.activeTurnId() !== null || work.queueState().owedEnteredSubmissions.length > 0
  return row.state === 'returned' && (busy || record?.pendingProviderSwitch !== undefined)
    ? 'Send this message again once the current turn ends.'
    : null
}

/** A manual Send's options: a pick's own, filtered for its agent, never the outgoing agent's saved
 *  on the card; otherwise the card's, unless a later switch superseded them. */
export function queuedSendOptions(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksOtherAgent: boolean
): Record<string, string> | undefined {
  if (picksOtherAgent && row.targetSelection) {
    return filterSupportedSwitchOptions(
      context.deps.agents,
      row.targetSelection.agent,
      row.targetSelection.options
    )
  }
  // Unreleased, a saved pick is ignored, and so are the options chosen for it.
  if (
    row.targetSelection &&
    !(context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())
  ) {
    return undefined
  }
  return row.options &&
    !queuedCardOptionsSupersededByProviderSwitch(row.queuedAt, record?.providerSwitchedAt)
    ? row.options
    : undefined
}

/** A Send whose hand-off never landed leaves no switch staged for it; one that committed keeps it. */
export async function unstageQueuedSendPick(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  submissionId: string
): Promise<void> {
  const journal = context.sessions.get(sessionId)?.journal
  if (!journal || (await journal.reads.submission(submissionId))) {
    return
  }
  if (
    context.deps.store.getRecord(sessionId)?.pendingProviderSwitch?.forSubmission !== submissionId
  ) {
    return
  }
  await context.deps.store.updateRecord(sessionId, {
    kind: 'clear-pending-provider-switch',
    now: context.now()
  })
  context.publishWorkChanged(sessionId)
}
