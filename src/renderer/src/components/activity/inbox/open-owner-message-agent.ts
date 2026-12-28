// Opens the agent behind a message whose row Activity no longer lists, such as one cleared since, on the
// computer that holds the message.
import { openResourceChat } from '@/components/status-bar/resources/session-actions/resource-session-navigation'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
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
import { mayResolveUnownedWorkspace } from './owner-message-place'

export function openOwnerMessageAgent(
  { worktreeId, paneKey }: OwnerMessage,
  messageHostId: ExecutionHostId
): void {
  if (!worktreeId) {
    return
  }
  const remote = messageHostId !== LOCAL_EXECUTION_HOST_ID
  const sessionId = paneKey ? chatPaneKeySessionId(paneKey) : null
  if (sessionId) {
    void openResourceChat(worktreeId, sessionId, remote ? messageHostId : undefined)
    return
  }
  // A server's workspace is the one it owns; any other resolves its host as every reveal does.
  const owned = remote
    ? selectKnownWorktreeById(useAppStore.getState(), worktreeId, messageHostId)
    : null
  if (remote && !owned && !mayResolveUnownedWorkspace(messageHostId)) {
    // Not on that server's list: this computer's workspace of the same id is not its place.
    return
  }
  const executionHostId = owned ? (owned.hostId ?? messageHostId) : null
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!pane || !revealTerminalPane({ worktreeId, ...pane, executionHostId })) {
    // The pane is closed: its workspace is the nearest place left.
    activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined)
  }
}
