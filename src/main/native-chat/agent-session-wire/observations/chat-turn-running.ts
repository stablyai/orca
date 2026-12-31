import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'

type ChatTurnState = Pick<
  StructuredAgentSessionStatusState,
  'latestRequest' | 'owesWork' | 'goalContinues' | 'pendingPromptIds' | 'summary'
>

/** Its lead turn runs, a send is owed or its goal continues, and no person is being asked. */
export function chatTurnRunning(state: ChatTurnState): boolean {
  // A goal paused on an open async question waits on the person, like a prompt.
  const goalContinues = state.goalContinues === true && !state.summary.openAsyncQuestion
  return wouldRun(state, goalContinues) && state.pendingPromptIds.length === 0
}

/** It would run on, but a person is being asked: it reads as not running, yet may still answer. */
export function chatAwaitsPerson(state: ChatTurnState): boolean {
  return wouldRun(state, state.goalContinues === true) && !chatTurnRunning(state)
}

/** Its person is being asked, also by an async question its finished turn left open, so it may still
 *  answer another agent. A turn that failed says so instead of waiting. */
export function chatMayAnswerAfterPerson(state: ChatTurnState): boolean {
  const leftOpen =
    state.summary.openAsyncQuestion !== undefined && state.latestRequest?.outcome !== 'failure'
  return chatAwaitsPerson(state) || (leftOpen && !chatTurnRunning(state))
}

function wouldRun(state: ChatTurnState, goalContinues: boolean): boolean {
  return state.latestRequest?.turnState === 'running' || state.owesWork || goalContinues
}

/** A chat's status as its journal stands now, without an async question the person skipped; null
 *  when the chat isn't loaded here. */
export type ChatStateReader = (
  sessionId: string
) => Promise<StructuredAgentSessionStatusState | null>

/** As `ChatStateReader`, but 'overtaken' when the chat changed during the read: that is not "stopped",
 *  and the chat is observed again once it can be read. */
export type ObservedChatStateReader = (
  sessionId: string
) => Promise<StructuredAgentSessionStatusState | 'overtaken' | null>
