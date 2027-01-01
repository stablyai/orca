import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useStructuredChatNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import type { SidebarThread } from '../thread-record'

/** What the thread's host says of its chat's name and fork; nothing for a terminal. */
export function useThreadChatNaming({ saved, paneKey, worktree, repo }: SidebarThread) {
  const target = saved?.chat ? structuredAgentSessionTargetForHost(saved.host) : null
  const pairedHost = target?.kind === 'environment' ? target.environmentId : null
  // Reading a name opens the host's feed, and a closed chat must not keep redialling an offline one.
  const reachable = useAppStoreKeyWhen(
    pairedHost !== null,
    'runtimeStatusByEnvironmentId',
    (statuses) => {
      const state = pairedHost && runtimeHostConnectionStateForEntry(statuses.get(pairedHost))
      return state === 'connected' || state === 'workspace-window-closed'
    },
    true
  )
  // A closed thread's pane key no longer names its chat.
  const chat = saved ? saved.chat : chatPaneKeySessionId(paneKey)
  return useStructuredChatNaming(
    saved?.host ?? getWorktreeExecutionHostId(worktree, repo ?? undefined),
    reachable ? chat : null
  )
}
