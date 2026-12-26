// Opens the agent behind a message whose row Activity no longer lists, such as one cleared since.
import { openResourceChat } from '@/components/status-bar/resources/session-actions/resource-session-navigation'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'

export function openOwnerMessageAgent({ worktreeId, paneKey }: OwnerMessage): void {
  if (!worktreeId) {
    return
  }
  const sessionId = paneKey ? chatPaneKeySessionId(paneKey) : null
  if (sessionId) {
    void openResourceChat(worktreeId, sessionId)
    return
  }
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!pane || !revealTerminalPane({ worktreeId, ...pane, executionHostId: null })) {
    // The pane is closed: its workspace is the nearest place left.
    activateAndRevealWorkspace(worktreeId)
  }
}
