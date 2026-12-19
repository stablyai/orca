import type { NativeChatBlock, NativeChatMessage } from '../../native-chat/native-chat-types'

/** Marks the end of a visible reply before an in-turn wakeup (such as a local subagent reply)
 *  resumes the same prompt, so the earlier reply stays visible and the wakeup starts a new message.
 *  It rides a wordless provider frame, which clients that predate it already draw nothing for. */
export const AGENT_SESSION_REPLY_BOUNDARY_FRAME = { provider: 'orca', kind: 'reply-boundary' }

export const AGENT_SESSION_REPLY_BOUNDARY_TEXT = `${AGENT_SESSION_REPLY_BOUNDARY_FRAME.provider} · ${AGENT_SESSION_REPLY_BOUNDARY_FRAME.kind}`

export function isAgentSessionReplyBoundaryFrame(
  frame: { provider: string; kind: string } | undefined
): boolean {
  return (
    frame?.provider === AGENT_SESSION_REPLY_BOUNDARY_FRAME.provider &&
    frame.kind === AGENT_SESSION_REPLY_BOUNDARY_FRAME.kind
  )
}

export function isAgentSessionReplyBoundaryBlock(block: NativeChatBlock): boolean {
  return block.type === 'text' && isAgentSessionReplyBoundaryFrame(block.providerFrame)
}

export function isAgentSessionReplyBoundary(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): boolean {
  return message.role === 'system' && message.blocks.some(isAgentSessionReplyBoundaryBlock)
}
