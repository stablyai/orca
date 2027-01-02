import type { ClaudeWorkMove } from '../../child-work/claude-running-step'
import { claudeLeadForegroundCalls } from '../../child-work/claude-child-work-roster'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ClaudeSession } from '../claude-structured-session-state'

// Bounded so an unanswered request still lets the steer through.
const CLAUDE_STEER_BACKGROUND_TIMEOUT_MS = 5_000

/** A steer interrupts the running step but waits on foreground work, so top-level subagents and commands move to the background; Ctrl+B would also move a subagent's own commands, which die when it ends. */
export async function backgroundClaudeWorkForSteer(
  session: ClaudeSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  logger: StructuredAgentSessionLogger
): Promise<ClaudeWorkMove> {
  const { childWork, connection } = session
  const move: ClaudeWorkMove = async (toolUseId) => {
    try {
      return await connection.backgroundTask(toolUseId, {
        timeoutMs: CLAUDE_STEER_BACKGROUND_TIMEOUT_MS
      })
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(logger).warn(
        'moving Claude foreground work to the background for a steer failed',
        {
          scope: 'claude-message-options',
          sessionId: input.sessionId,
          clientMessageId: input.clientMessageId,
          error
        }
      )
      return false
    }
  }
  const { step } = childWork
  await Promise.all(claudeLeadForegroundCalls(childWork).map((id) => step.ask(id, move)))
  return move
}
