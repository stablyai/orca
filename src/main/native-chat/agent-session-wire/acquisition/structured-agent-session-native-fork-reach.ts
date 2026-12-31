import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleBelongsTo } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

/** Claude's own copy reads a reply's session wherever it is saved; Codex's forks the head thread. */
export function nativeForkCopyReaches(
  selectedItemId: string,
  head: AgentSessionProviderHandle
): boolean {
  const reply = parseAgentJournalItemKey(selectedItemId)
  if (!reply || reply.provider === 'orca') {
    return true
  }
  const replyAgent = reply.provider === 'legacy' ? reply.agent : reply.provider
  const codexThreadId =
    reply.provider === 'codex'
      ? reply.threadId
      : reply.provider === 'legacy' && reply.agent === 'codex'
        ? reply.sessionId
        : null
  return (
    agentSessionProviderHandleBelongsTo(head, replyAgent) &&
    (codexThreadId === null || codexThreadId === head.nativeId)
  )
}
