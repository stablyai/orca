import { useAppStore } from '@/store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const quiet = {
  unavailable: () => {},
  gone: () => {},
  hostCannotOpen: () => {},
  notLocated: () => {}
}

/** Opens the chat where it goes on, with the unsent draft, and closes the copy's tab.
 *  False when it can't be opened; the copy then says so itself. */
export async function followMovedChat(
  from: { sessionId: string; tabId?: string },
  to: { sessionId: string; target: RuntimeClientTarget }
): Promise<boolean> {
  const [{ openDesktopStructuredSession }, { moveChatDraft }] = await Promise.all([
    import('@/lib/agent-session/open/activate-ai-vault-structured-session'),
    import('@/lib/agent-session/launch/structured-chat-moved-project')
  ])
  const result = await openDesktopStructuredSession(
    {
      kind: 'sender',
      party: {
        address: `orca_session_id:${to.sessionId}`,
        terminalHandle: null,
        orcaSessionId: null
      },
      messageIds: []
    },
    { target: to.target, allowPairedRedirect: false, feedback: quiet }
  )
  if (result.kind !== 'opened') {
    return false
  }
  await moveChatDraft(
    {
      sessionId: result.target.sessionId,
      worktreeId: result.target.worktreeId,
      executionHostId: executionHostIdForStructuredTarget(to.target)
    },
    structuredAgentSessionDraftScopeKey(from.sessionId)
  )
  if (from.tabId) {
    useAppStore.getState().closeUnifiedTab(from.tabId, { recordInteraction: false })
  }
  return true
}
