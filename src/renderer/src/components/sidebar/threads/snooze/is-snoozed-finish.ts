import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { SavedThread } from '../thread-record'
import { useUnifiedThreads } from '../unified/unified-threads-store'

type FinishIdentity = Pick<SavedThread, 'workspace'> &
  Partial<Pick<SavedThread, 'host' | 'agent' | 'provider' | 'turn' | 'sentAt'>>

/** Delivery can beat both the wake timer and the sidebar's next status update. */
export function isSnoozedFinish(
  paneKey: string | undefined,
  agentState: string | undefined,
  outcome: AgentTurnOutcome | undefined,
  identity: FinishIdentity
): boolean {
  if (
    paneKey === undefined ||
    agentState === 'waiting' ||
    agentState === 'blocked' ||
    outcome === 'failure' ||
    outcome === 'interruption' ||
    outcome === 'unconfirmed'
  ) {
    return false
  }
  const { snoozedPanes, records } = useUnifiedThreads.getState()
  const record = snoozedPanes.has(paneKey) && records.get(paneKey)
  if (!record || (record.snoozedUntil ?? 0) <= Date.now()) {
    return false
  }
  // Reusing a terminal pane or sending a new message ends the old mute.
  return (
    record.workspace === identity.workspace &&
    (!identity.host || identity.host === record.host) &&
    (!identity.agent || identity.agent === record.agent) &&
    (!identity.provider || !record.provider || identity.provider === record.provider) &&
    (identity.turn ?? 0) <= (record.turn || record.at) &&
    (identity.sentAt ?? 0) <= (record.sentAt ?? record.at)
  )
}
