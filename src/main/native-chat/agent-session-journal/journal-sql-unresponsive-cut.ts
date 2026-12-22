// A root turn its agent failed to run, crashed in, or lost to a busy provider: what a fallback agent can take.
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import {
  agentFallbackFailureTrigger,
  type AgentFallbackFailureTrigger
} from '../../../shared/agent-session/failures/agent-fallback-failure-trigger'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { orcaStopCauseOfRow } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { latestRequestBoundary } from './journal-sql-status-cuts'
import { turnPickedByPerson } from './journal-sql-turn-pick'

export type UnresponsiveAgentTrigger = Exclude<
  AgentFallbackFailureTrigger,
  'usage-limit' | 'sign-in'
>

/** A cut a fallback move answers like a usage-limit cut; it has no reset and starts no chain. */
export type HostUnresponsiveCut = HostUsageLimitCut & { unresponsive: UnresponsiveAgentTrigger }

/** The latest root turn, when one of its own status rows says its agent could not start, ended mid-turn
 *  or found its provider unavailable, and nothing was sent since. Usage limits and sign-in failures keep
 *  their own paths; an Orca stop, a person's cancel or any other failure is not one of these. */
export function readJournalSqlUnresponsiveCut(
  state: JournalSqlStatusContext,
  floor = 0
): HostUnresponsiveCut | null {
  const latest = latestRequestBoundary(state, floor)
  if (
    latest.kind !== 'turn' ||
    (latest.verdict !== 'failure' && latest.verdict !== 'interruption')
  ) {
    return null
  }
  let unresponsive: UnresponsiveAgentTrigger | null = null
  for (const { item } of state.select({
    kind: 'scoped-statuses',
    turnItemId: latest.item.itemId,
    floor
  })) {
    const displayed = state.displayed(item.itemId)
    if (!displayed || !isRootAgentJournalItem(displayed) || displayed.body.kind !== 'status') {
      continue
    }
    // Orca's own stop writes an exit row too; it is never the agent's crash.
    if (orcaStopCauseOfRow(displayed)) {
      return null
    }
    const trigger = agentFallbackFailureTrigger(
      readAgentSessionFailureFact(displayed.body.failure)?.kind
    )
    if (trigger === 'usage-limit' || trigger === 'sign-in') {
      return null
    }
    unresponsive ??= trigger
  }
  if (!unresponsive) {
    return null
  }
  const fence = state.itemFence(latest.item.itemId)
  return {
    turnItemId: latest.item.itemId,
    chain: 0,
    unresponsive,
    ...(turnPickedByPerson(state, latest.item) ? { explicitPick: true as const } : {}),
    ...(fence === undefined ? {} : { fence }),
    turnEndedAt: latest.lifecycle.completedAt ?? latest.item.recoveredAt
  }
}
