import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openResourceChat } from '@/components/status-bar/resources/session-actions/resource-session-navigation'
import { revealAgentPane } from '@/lib/workspace/activation/reveal-agent-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { selectMessageHostId } from './activity-inbox-message-source'

export function openOwnerMessageAgent(
  { worktreeId, paneKey }: OwnerMessage,
  messageHostId: ExecutionHostId
): void {
  if (!worktreeId) {
    return
  }
  const state = useAppStore.getState()
  const local = messageHostId === LOCAL_EXECUTION_HOST_ID
  const owned = local ? null : selectKnownWorktreeById(state, worktreeId, messageHostId)
  const executionHostId = local
    ? selectMessageHostId(state, worktreeId, null)
    : owned
      ? (owned.hostId ?? messageHostId)
      : isPairedWebClientWindow()
        ? messageHostId
        : null
  if (!executionHostId) {
    return
  }
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (pane && revealAgentPane({ worktreeId, ...pane, executionHostId })) {
    return
  }
  const sessionId = paneKey ? chatPaneKeySessionId(paneKey) : null
  if (sessionId) {
    void openResourceChat(worktreeId, sessionId, local ? undefined : messageHostId)
    return
  }
  activateAndRevealWorkspace(worktreeId, { executionHostId })
}
