import {
  attentionOriginWasRead,
  type AgentSessionAttentionEdge,
  type StructuredAttentionOrigin,
  type StructuredAttentionRead
} from '../../../../../../shared/agent-session/view/agent-session-attention'

/** The newest read of the chat, and the newest that was an explicit mark-read. */
export type StructuredPromptReads = {
  latest?: StructuredAttentionRead
  explicit?: StructuredAttentionRead
  /** A newer live status already answered the prompt: keep local unread, drop its stale banner. */
  suppressDelivery?: boolean
}

/** `read`: the prompt raises nothing; `viewed`: a read of any kind already covers it. */
export function readStructuredPrompt(
  edge: AgentSessionAttentionEdge,
  origin: StructuredAttentionOrigin | undefined,
  reads: StructuredPromptReads | undefined,
  alertsWhileViewed: boolean
): { read: boolean; viewed: boolean } {
  if (edge.type !== 'prompt' || !origin) {
    return { read: false, viewed: false }
  }
  const viewed = reads?.latest !== undefined && attentionOriginWasRead(origin, reads.latest)
  const marked = reads?.explicit !== undefined && attentionOriginWasRead(origin, reads.explicit)
  return { read: marked || (!alertsWhileViewed && viewed), viewed }
}
