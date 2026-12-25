import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpAgentError } from '../transport/acp-errors'

/** Orca's own stop of an agent's background task. */
export type AcpBackgroundTaskStop = {
  /** Probe without a target to establish support without killing a task. */
  probe: { method: string; params: unknown }
  /** Only explicit route rejection hides Stop. */
  lacksRoute(error: AcpAgentError): boolean
  request(sessionId: string, taskId: string): { method: string; params: unknown }
  /** A missing task may still report its own ending later. */
  response(value: unknown, taskId: string): 'killed' | 'gone' | 'refused'
}

/** The agent's own kill of a background task, which ends that task like a user's cancel. */
export type AcpAgentTaskKill = {
  /** A completed kill call. */
  isKill(call: AgentJournalToolCallItem): boolean
  /** A failed task update that reads like a cancel; a kill in its turn makes it a stop. */
  isTermination(
    update: ToolCallUpdate,
    exitCode: number | undefined,
    output: string | undefined
  ): boolean
}
