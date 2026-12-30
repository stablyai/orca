import { useAppStore } from '@/store'
import { moveChatDraft } from '@/lib/agent-session/launch/structured-chat-moved-project'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** Opens the chat where it goes on and closes the copy's tab, if named; else says why it can't. */
export async function followMovedChat(
  from: { sessionId: string; tabId?: string },
  sessionId: string,
  target: RuntimeClientTarget
): Promise<'opened' | 'deleted' | 'failed'> {
  const { openDesktopStructuredSession } =
    await import('@/lib/agent-session/open/activate-ai-vault-structured-session')
  const address = `orca_session_id:${sessionId}`
  const silent = () => {}
  const result = await openDesktopStructuredSession(
    {
      kind: 'sender',
      party: { address, terminalHandle: null, orcaSessionId: null },
      messageIds: []
    },
    {
      target,
      allowPairedRedirect: false,
      feedback: { unavailable: silent, gone: silent, hostCannotOpen: silent, notLocated: silent }
    }
  )
  if (result.kind !== 'opened') {
    return result.kind === 'failed' && result.failure.reason === 'gone' ? 'deleted' : 'failed'
  }
  // In a split the new chat may be on screen already, and then doesn't take the draft by itself.
  const executionHostId = executionHostIdForStructuredTarget(target)
  await moveChatDraft({ ...result.target, executionHostId }, from.sessionId)
  if (from.tabId) {
    useAppStore.getState().closeUnifiedTab(from.tabId, { recordInteraction: false })
  }
  return 'opened'
}
