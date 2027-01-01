import type { NativeChatMessage } from '../../native-chat/native-chat-types'

/** One workflow agent's own transcript, newest rows. `revision` lets a poll skip an unchanged read. */
export type AgentSessionWorkflowAgentTranscript =
  | { status: 'read'; revision: string; messages: NativeChatMessage[]; hasMore: boolean }
  | { status: 'unchanged' }
  /** Not written yet, or gone. */
  | { status: 'missing' }

export const AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHOD =
  'agentSession.workflowAgentTranscript' as const
