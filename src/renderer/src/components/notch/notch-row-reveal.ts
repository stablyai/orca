import { revealHostTerminalPane } from '@/hooks/ipc-events/terminal/terminal-pane-reveal-ipc-bridge'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import { structuredAgentSessionIdFromTabId } from '../../../../shared/agent-session/view/structured-agent-session-tab-id'
import type { NotchFocusPaneRequest } from '../../../../shared/notch/notch-snapshot'

export type NotchRowRevealDeps = {
  revealTerminal: typeof revealHostTerminalPane
  revealWorkspace: (worktreeId: string) => unknown
  activateChat: typeof activateStructuredAgentSessionById
  activateChatOnOwner: typeof activateStructuredAgentSessionTabOnOwner
}

const defaultDeps: NotchRowRevealDeps = {
  revealTerminal: revealHostTerminalPane,
  revealWorkspace: (worktreeId) => activateAndRevealWorkspace(worktreeId),
  activateChat: activateStructuredAgentSessionById,
  activateChatOnOwner: activateStructuredAgentSessionTabOnOwner
}

/** Navigates the app window to the agent behind a notch row: its terminal pane, or its chat. */
export function revealNotchRow(
  args: NotchFocusPaneRequest,
  deps: NotchRowRevealDeps = defaultDeps
): void {
  // Why: a native chat's pane key names its conversation, not a tab, so the terminal reveal
  // would land on the workspace's terminal instead of the chat the row stands for.
  const chatSessionId = args.tabId ? structuredAgentSessionIdFromTabId(args.tabId) : null
  if (chatSessionId) {
    if (deps.revealWorkspace(args.worktreeId) === false) {
      return
    }
    if (!deps.activateChat({ worktreeId: args.worktreeId, sessionId: chatSessionId })) {
      // A chat not mounted in this window yet opens when the host's activation arrives.
      deps.activateChatOnOwner(args.worktreeId, chatSessionId)
    }
    return
  }
  // Why the shared reveal: it also opens the floating panel and paired-server workspaces.
  deps.revealTerminal({
    worktreeId: args.worktreeId,
    tabId: args.tabId,
    leafId: args.leafId,
    executionHostId: null
  })
}
