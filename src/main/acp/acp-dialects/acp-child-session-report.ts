import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import type { SessionNotification } from '../generated/acp-protocol.generated'

/** A subagent's own report, relayed on its root session; it never opens or ends the root's turns. */
export type AcpChildSessionReport = {
  rootSessionId: string
  agentId: string
  /** Set for a child of another child. */
  parentAgentId?: string
  label?: string
  state?: NativeChatSubagentState
  tokens?: number
  facts?: { model?: string; effort?: string; totalTokens?: number }
  /** The child began an execution. */
  started?: true
  /** Why a failed child failed. */
  error?: string
  /** Tool-only child update from the root stream; attribute rows without opening live child-work state. */
  updateOnly?: true
  update?: SessionNotification
}
