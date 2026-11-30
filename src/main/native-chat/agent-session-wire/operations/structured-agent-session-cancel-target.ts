import type { StructuredWorkerInterrupt } from '../termination/structured-worker-turn-interrupt'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { readContextStructuredAgentSessionTurn } from '../observations/structured-agent-session-read-work'
import {
  structuredAgentSessionNamedTurnScope,
  structuredAgentSessionStopNamesTurnNotLive,
  structuredAgentSessionStoppedTurnId
} from '../termination/structured-agent-session-turn-stop-notes'
import {
  isStructuredAgentSessionCommandTurnId,
  structuredAgentSessionCommandWasStopped
} from './structured-agent-session-command-turn'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

/** A chat Stop's accepted target and request feedback survive later dispatch settlement. */
export type AcceptedChatStop = {
  turnId: string | null
  turnScope: AgentJournalTurnScope
  previouslyStopped: boolean
  requestNoteWrite?: Promise<void>
}

export async function readCancelTarget(
  ctx: AgentSessionTurnContext,
  input: {
    turnId?: string
    acceptedStop?: AcceptedChatStop
    workerInterrupt?: StructuredWorkerInterrupt
  },
  canEndChild: boolean
) {
  // Target current work only; an ended generation’s turn remains ineligible before cleanup lands.
  // Capture the note’s turn before cancel can settle it.
  const live =
    input.workerInterrupt && input.acceptedStop
      ? { activeTurnId: input.acceptedStop.turnId, turnScope: input.acceptedStop.turnScope }
      : await readContextStructuredAgentSessionTurn(ctx)
  const turnScope =
    input.acceptedStop?.turnScope ??
    (input.turnId !== undefined
      ? await structuredAgentSessionNamedTurnScope(ctx.journal, input.turnId)
      : null) ??
    live.turnScope
  const liveTurnId = live.activeTurnId
  // Read with the live turn, before the cancel settles it: the note is keyed by this turn.
  const stoppedTurnId = input.acceptedStop
    ? input.acceptedStop.turnId
    : structuredAgentSessionStoppedTurnId({ activeTurnId: () => liveTurnId }, input.turnId)
  const namesTurnNotLive = structuredAgentSessionStopNamesTurnNotLive(input.turnId, liveTurnId)
  const runningCommand =
    canEndChild &&
    liveTurnId !== null &&
    isStructuredAgentSessionCommandTurnId(liveTurnId) &&
    !namesTurnNotLive
  const stoppedBefore =
    runningCommand &&
    (input.acceptedStop?.previouslyStopped ??
      (await structuredAgentSessionCommandWasStopped(ctx.journal, liveTurnId)))
  return { turnScope, stoppedTurnId, namesTurnNotLive, runningCommand, stoppedBefore }
}

/** Never kill a different turn; child exit reads at rest even while its cleanup waits behind Stop. */
export async function stillRunsStoppedTurn(
  ctx: Pick<AgentSessionTurnContext, 'journal' | 'fence' | 'currentWork' | 'readWork'>,
  stoppedTurnId: string | null
): Promise<boolean> {
  const { working, activeTurnId } = await readContextStructuredAgentSessionTurn(ctx)
  // Working without an open turn after the captured turn means a later send.
  return working && (stoppedTurnId === null || activeTurnId === stoppedTurnId)
}
