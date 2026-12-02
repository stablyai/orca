import type { NativeChatBlock, NativeChatMessage } from '../../native-chat/native-chat-types'

/** Marks the end of a visible reply before an in-turn wakeup (such as a local subagent reply)
 *  resumes the same prompt, so the earlier reply stays visible and the wakeup starts a new message. */
export const AGENT_SESSION_REPLY_BOUNDARY_PRESENTATION = 'reply-boundary'

export function isAgentSessionReplyBoundaryBlock(block: NativeChatBlock): boolean {
  return block.type === 'text' && block.presentation === AGENT_SESSION_REPLY_BOUNDARY_PRESENTATION
}

export function isAgentSessionReplyBoundary(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>
): boolean {
  return message.role === 'system' && message.blocks.some(isAgentSessionReplyBoundaryBlock)
}
