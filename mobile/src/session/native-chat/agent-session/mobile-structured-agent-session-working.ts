import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  runningStructuredAgentSessionTurnId,
  structuredAgentSessionHostSaysWorking
} from '../../../../../src/shared/agent-session/view/structured-agent-session-live-turn'
import { isStructuredAgentSessionMainAgentWorking } from '../../../../../src/shared/agent-session/view/structured-agent-session-main-agent-working'

export function mobileStructuredAgentSessionWorking(state: StructuredAgentSessionState): boolean {
  return structuredAgentSessionHostSaysWorking(state.working, () =>
    isStructuredAgentSessionMainAgentWorking(
      runningStructuredAgentSessionTurnId(state),
      state.submissions,
      state.fence
    )
  )
}

export function preWorkAgent(
  { state, savedAt }: { state: StructuredAgentSessionState; savedAt: number | null },
  transcript: { messages: readonly unknown[]; clearing: boolean },
  busy: boolean,
  queued: { cards: readonly unknown[] },
  harness: { pickedTargetSelection?: { agent: string } }
): string | null {
  return state.status === 'ready' &&
    savedAt === null &&
    transcript.messages.length === 0 &&
    !state.hasOlder &&
    state.latestTurn == null &&
    state.submissions.length === 0 &&
    !transcript.clearing &&
    !busy &&
    queued.cards.length === 0
    ? (harness.pickedTargetSelection?.agent ?? null)
    : null
}
