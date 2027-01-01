import { claudeLeadForegroundCalls } from '../../child-work/claude-child-work-roster'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

// Bounded so an unanswered request still lets the steer through.
const CLAUDE_STEER_BACKGROUND_TIMEOUT_MS = 5_000

/** A steer Claude reads only once the lead's calls are in the background. Its waiter carries this until
 *  Claude takes, refuses or cancels the steer, or a Stop takes it back. */
export type ClaudeSteerMoveWait = { move: (toolUseId: string) => Promise<void>; written: boolean }

/** A steer interrupts the running step but waits on foreground work, so top-level subagents and commands move to the background; Ctrl+B would also move a subagent's own commands, which die when it ends. */
export async function backgroundClaudeWorkForSteer(
  session: ClaudeSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  logger: StructuredAgentSessionLogger
): Promise<ClaudeSteerMoveWait['move']> {
  const { connection, childWork } = session
  const move = (toolUseId: string): Promise<void> =>
    childWork.moves
      .ask(toolUseId, () =>
        connection.backgroundTask(toolUseId, { timeoutMs: CLAUDE_STEER_BACKGROUND_TIMEOUT_MS })
      )
      .catch((error: unknown) =>
        neverThrowingStructuredAgentSessionLogger(logger).warn(
          'moving Claude foreground work to the background for a steer failed',
          {
            scope: 'claude-message-options',
            sessionId: input.sessionId,
            clientMessageId: input.clientMessageId,
            error
          }
        )
      )
  await Promise.all(claudeLeadForegroundCalls(childWork).map(move))
  return move
}

/** As the steer is admitted: a wait if calls made or reported meanwhile are still to move. */
export function awaitClaudeSteerMoves(
  session: ClaudeSession,
  waiter: ClaudeDispatchWaiter,
  move: ClaudeSteerMoveWait['move']
): ClaudeSteerMoveWait | undefined {
  if (session.childWork.moves.pending(claudeLeadForegroundCalls(session.childWork))) {
    waiter.moveWait = { move, written: false }
  }
  return waiter.moveWait
}

/** Moves each reported call once, while a written steer waits for it. */
export function moveClaudeWorkForWaitingSteers(session: ClaudeSession): void {
  const wait = session.dispatchWaiters.find((waiter) => waiter.moveWait?.written)?.moveWait
  if (wait) {
    const { moves } = session.childWork
    moves.unasked(claudeLeadForegroundCalls(session.childWork)).forEach((id) => void wait.move(id))
  }
}

/** A Stop ends every wait; the returned undo is for one Claude refuses. */
export function takeBackClaudeSteerMoves(session: ClaudeSession): () => void {
  const taken = session.dispatchWaiters.map((waiter) => ({ waiter, wait: waiter.moveWait }))
  taken.forEach(({ waiter }) => delete waiter.moveWait)
  return () => {
    taken.forEach(({ waiter, wait }) => wait && (waiter.moveWait = wait))
    moveClaudeWorkForWaitingSteers(session)
  }
}
