import type { projectStructuredAgentSessionStatusState } from '#shared/agent-session/view/structured-agent-session-projection'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { JournalWriterCommit } from '../writing/journal-writer-changes'
import type { ConnectorTurnCommand } from '#shared/connectors/connector-turn-activity-line'
import type { NativeChatToolCategory } from '#shared/native-chat/tools/native-chat-tool-icon'

export type JournalStatusState = ReturnType<typeof projectStructuredAgentSessionStatusState> & {
  /** Why the settled latest request failed, typed; absent unless its verdict is a failure. */
  turnFailure?: AgentSessionFailureFact
  /** The command `summary.toolName` runs; host-only, so rows and clients keep the preview alone. */
  toolCommand?: ConnectorTurnCommand
  runningToolCategory?: NativeChatToolCategory
  planWrite?: JournalWriterCommit['planWrite']
  /** The newest answer is a bot's quiet marker. */
  quietAnswer?: true
  /** Another refused delivery of the same mail since the last accepted send. */
  repeatedMailRefusal?: true
  /** The newest turn, running or settled, wrote no root assistant prose of its own. */
  withoutAssistantMessage?: true
  /** The row behind `summary.lastAssistantMessage`; host-only, for telling a reply once. */
  lastAssistantItemId?: string
  /** Set by the host: the latest request ended in a way its host keeps quiet. */
  quiet?: true
}
