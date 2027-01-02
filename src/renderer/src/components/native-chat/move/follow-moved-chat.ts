import { useAppStore } from '@/store'
import { moveChatDraft } from '@/lib/agent-session/launch/structured-chat-moved-project'
import { executionHostIdForStructuredTarget as hostOf } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const silent = () => {}
const feedback = { unavailable: silent, gone: silent, hostCannotOpen: silent, notLocated: silent }
export async function followMovedChat(
  from: { sessionId: string; tabId?: string },
  sessionId: string,
  target: RuntimeClientTarget
): Promise<'opened' | 'deleted' | 'failed'> {
  // A bot's home is new there, and a window that doesn't know it yet would end on the start page.
  const runtimeEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  // The opener watches where the person goes only from its own start on.
  const intent = watchChatOpenIntent()
  const mod = await useAppStore
    .getState()
    .fetchFolderWorkspaces({ runtimeEnvironmentId, withGroups: true })
    .then(() => import('@/lib/agent-session/open/activate-ai-vault-structured-session'))
    .then((opener) => (intent.moved() ? null : opener))
    .finally(() => intent.stop())
  if (!mod) {
    return 'failed'
  }
  const address = `orca_session_id:${sessionId}`
  const party = { address, terminalHandle: null, orcaSessionId: null }
  const res = await mod.openDesktopStructuredSession(
    { kind: 'sender', party, messageIds: [] },
    { target, allowPairedRedirect: false, feedback }
  )
  if (res.kind !== 'opened') {
    return res.kind === 'failed' && res.failure.reason === 'gone' ? 'deleted' : 'failed'
  }
  await moveChatDraft({ ...res.target, executionHostId: hostOf(target) }, from.sessionId)
  if (from.tabId) {
    useAppStore.getState().closeUnifiedTab(from.tabId, { recordInteraction: false })
  }
  return 'opened'
}
