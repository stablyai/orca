// Orca Cloud's per-turn file checkpoint, taken as a handover starts (structured-agent-session-handover.ts).
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionHandoverContext } from '../host/structured-agent-session-host-types'

/**
 * A message that opens a turn gets a file checkpoint first, taken before the agent can write; one
 * that joins a running turn would snapshot the agent mid-edit, so it gets none. Returns its release.
 */
export async function openingTurnCheckpoint(
  ctx: Pick<AgentSessionHandoverContext, 'captureTurnCheckpoint'>,
  turnScope: { kind: string },
  clientMessageId: string,
  attempt: { signal: AbortSignal } | undefined
): Promise<(() => void) | undefined> {
  if (turnScope.kind !== 'thread' || !ctx.captureTurnCheckpoint || attempt?.signal.aborted) {
    return undefined
  }
  return await ctx.captureTurnCheckpoint(
    agentJournalSubmissionKey(clientMessageId),
    attempt?.signal
  )
}
