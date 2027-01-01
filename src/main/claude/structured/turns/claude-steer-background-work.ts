import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { claudeLeadForegroundCalls } from '../../child-work/claude-child-work-roster'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ClaudeSession } from '../claude-structured-session-state'

// Bounded so an unanswered request still lets the steer through.
const CLAUDE_STEER_BACKGROUND_TIMEOUT_MS = 5_000

/** Claude can't move a command until it reports it, and a steer written before that waits for the
 *  whole command. The time limit is only for a report that never comes. */
async function waitForStartingCommand(
  { childWork, translator }: ClaudeSession,
  signal: AbortSignal | undefined
): Promise<void> {
  const waits = () =>
    childWork.startingCommands.any &&
    claudeLeadForegroundCalls(childWork).length === 0 &&
    // A command waiting for approval has not begun.
    translator?.journalPrompts.openCards().next().done !== false
  if (!waits()) {
    return
  }
  let expired = false
  const limit = delay(CLAUDE_STEER_BACKGROUND_TIMEOUT_MS, undefined, { ref: false }).then(() => {
    expired = true
  })
  while (!expired && waits()) {
    await waitForPromiseWithSignal(
      Promise.race([childWork.startingCommands.changed, limit]),
      signal
    )
  }
}

/** A steer interrupts the running step but waits on foreground work, so top-level subagents and commands move to the background; Ctrl+B would also move a subagent's own commands, which die when it ends. */
export async function backgroundClaudeWorkForSteer(
  session: ClaudeSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  logger: StructuredAgentSessionLogger
): Promise<void> {
  await waitForStartingCommand(session, input.signal)
  // Commands begun together are reported one by one: the second look takes the later ones.
  for (let look = 0; look < 2; look++) {
    const moves = claudeLeadForegroundCalls(session.childWork).map((toolUseId) =>
      session.connection.backgroundTask(toolUseId, {
        timeoutMs: CLAUDE_STEER_BACKGROUND_TIMEOUT_MS
      })
    )
    for (const move of await Promise.allSettled(moves)) {
      if (move.status === 'rejected') {
        neverThrowingStructuredAgentSessionLogger(logger).warn(
          'moving Claude foreground work to the background for a steer failed',
          {
            scope: 'claude-message-options',
            sessionId: input.sessionId,
            clientMessageId: input.clientMessageId,
            error: move.reason
          }
        )
      }
    }
  }
}
