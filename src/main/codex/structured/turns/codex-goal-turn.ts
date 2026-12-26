import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { isCodexGoalActive, isCodexGoalFrameMethod } from '../journal/codex-goal-journal-rows'
import { isCodexHistoricalReplay } from '../launch/codex-auth-retirement'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

/** Codex never says what opened a turn: with a goal active, one no send can have opened is the goal's. */
export function noteCodexGoalTurn(
  session: Pick<
    CodexSession,
    'threadId' | 'connection' | 'dispatchEchoes' | 'goalActive' | 'goalTurnId'
  >,
  method: string,
  params: unknown
): void {
  const opened = method === 'turn/started'
  const goalFrame = isCodexGoalFrameMethod(method)
  const { threadId } = session
  if ((!opened && !goalFrame) || (readCodexThreadId(params) ?? threadId) !== threadId) {
    return
  }
  if (goalFrame) {
    session.goalActive = isCodexGoalActive(method, params)
    return
  }
  const turnId = readCodexTurnId(params)
  if (turnId) {
    // The send behind a replayed turn belongs to an earlier acquisition, so its opener is unknown.
    session.goalTurnId =
      session.goalActive &&
      !isCodexHistoricalReplay(session) &&
      !session.dispatchEchoes.mayHaveOpened(threadId, turnId)
        ? turnId
        : undefined
  }
}

/** A goal's next turn starts within milliseconds, so waiting messages join its turns instead of
 *  racing for the gap. A steer would cut off an answer being written, so they wait that out. */
export function codexQueueBoundaryState(
  session: Pick<CodexSession, 'activeTurnIds' | 'goalTurnId' | 'writingAnswer'> | undefined
): 'drain' | undefined {
  return session?.goalTurnId !== undefined &&
    session.activeTurnIds?.has(session.goalTurnId) &&
    !session.writingAnswer
    ? 'drain'
    : undefined
}
