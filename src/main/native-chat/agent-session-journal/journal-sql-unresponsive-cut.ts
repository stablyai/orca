// A root turn its agent failed to run, crashed in, or lost to a busy provider: what a fallback agent can take.
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentFallbackFailureTrigger,
  type AgentFallbackFailureTrigger
} from '#shared/agent-session/failures/agent-fallback-failure-trigger'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { orcaStopCauseOfRow } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { readJournalSqlRefusedSendCut } from './journal-sql-refused-send-cut'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { latestRequestBoundary } from './journal-sql-status-cuts'
import { turnPickedByPerson } from './journal-sql-turn-picked-by-person'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCarriedCard } from '#shared/agent-session/journal/agent-journal-bot-message-fields'

export type UnresponsiveAgentTrigger = Exclude<
  AgentFallbackFailureTrigger,
  'usage-limit' | 'sign-in'
>

/** A cut a fallback move answers like a usage-limit cut; it has no reset and starts no chain.
 *  `refusedSend`: the send its agent never took, which ran no turn. */
export type HostUnresponsiveCut = HostUsageLimitCut & {
  unresponsive: UnresponsiveAgentTrigger | 'hung'
  refusedSend?: string
  /** The refused send's message, which the move carries to the next agent; its card, when it was
   *  kept as one, is settled by the move's admission so it never runs twice. */
  refusedCarry?: {
    blocks: AgentJournalMessageItem['blocks']
    card?: AgentJournalCarriedCard
    /** Who asked it, unless the owner did: the turn that carries it acts for them. */
    askers?: AgentJournalMessageItem['carriedAskers']
    /** As on the message: spans of its own words, before the move's notice shifts them. */
    quoted?: AgentJournalMessageItem['quoted']
    skills?: AgentJournalMessageItem['skills']
  }
}

/** A refused send by its client message id, or a turn Orca stopped because it hung; `running`
 *  reads that turn before Orca stops it. */
export type UnresponsiveCutTarget = { refusedSend: string } | { hungTurn: string; running?: true }

/** The latest root turn, when one of its own status rows says its agent could not start, ended mid-turn
 *  or found its provider unavailable, or it is the `hungTurn` Orca stopped, and nothing was sent since. Usage limits and sign-in failures keep
 *  their own paths; an Orca stop, a person's cancel or any other failure is not one of these. */
export function readJournalSqlUnresponsiveCut(
  state: JournalSqlStatusContext,
  floor = 0,
  target?: UnresponsiveCutTarget
): HostUnresponsiveCut | null {
  if (target && 'refusedSend' in target) {
    return readJournalSqlRefusedSendCut(state, target.refusedSend)
  }
  const hung = target?.hungTurn
  const latest = latestRequestBoundary(state, floor, undefined, undefined, false, true)
  if (
    latest.kind !== 'turn' ||
    (hung !== undefined && latest.item.itemId !== hung) ||
    (target?.running !== true &&
      latest.verdict !== 'failure' &&
      latest.verdict !== 'interruption' &&
      (hung === undefined || latest.verdict !== 'cancellation'))
  ) {
    return null
  }
  let unresponsive: HostUnresponsiveCut['unresponsive'] | null = hung === undefined ? null : 'hung'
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
