import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  isTabOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import { isStructuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { TerminalPaneRevealTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { revealTerminalPane, revealTerminalPaneUntilShown } from './reveal-terminal-pane'
import type { WaitForShownTerminalPaneOptions } from './shown-terminal-pane'
import { activateAndRevealWorkspace } from './worktree-activation'
import type { WorkspaceRevealOptions } from './worktree-activation-outcome'

/** Reveals an agent's chat or terminal; a chat's pane address names its conversation, not its tab id. */
export function revealAgentPane(
  pane: TerminalPaneRevealTarget,
  options?: Pick<WorkspaceRevealOptions, 'showWorkspaceList'>
): boolean {
  return revealDrawnChat(pane, options) ?? revealTerminalPane(pane, options)
}

/** True only once the pane is on screen: a paired server can name a chat this window has yet to draw. */
export async function revealAgentPaneUntilShown(
  pane: TerminalPaneRevealTarget,
  options?: WaitForShownTerminalPaneOptions
): Promise<boolean> {
  const isExpired = (): boolean =>
    options?.signal?.aborted === true ||
    (options?.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs)
  if (isExpired()) {
    return false
  }
  const revealed = revealDrawnChat(pane)
  if (revealed !== null) {
    return revealed
  }
  const shown = await revealTerminalPaneUntilShown(pane, options)
  if (!shown || options?.signal?.aborted) {
    return false
  }
  // Drawn by now: activate it like any chat, which also tells its server.
  return isStructuredAgentSessionHostTabId(pane.tabId) ? (revealDrawnChat(pane) ?? false) : shown
}

/** Null when this window draws no such chat. */
function revealDrawnChat(
  pane: TerminalPaneRevealTarget,
  options?: Pick<WorkspaceRevealOptions, 'showWorkspaceList'>
): boolean | null {
  const state = useAppStore.getState()
  const tab = findTabByIdOrChatAlias(state.unifiedTabsByWorktree[pane.worktreeId], pane.tabId)
  const target =
    tab?.contentType === 'agent-session' ? structuredAgentSessionTargetForTab(state, tab) : null
  if (!tab || !target) {
    return null
  }
  const owner = structuredAgentSessionOwnerForTab(state, tab)
  // Why: a chat kept on this computer can sit in a folder that a WSL host now owns.
  const hostId =
    owner && findKnownWorktreeById(state, pane.worktreeId, owner)
      ? owner
      : (pane.executionHostId ?? findKnownWorktreeById(state, pane.worktreeId)?.hostId)
  if (
    !isTabOwnedByThisWindow(pane.worktreeId, tab.id, hostId) &&
    selectInOwnerWindow(workspaceRefForRenderer(pane.worktreeId, hostId), tab.id)
  ) {
    return true
  }
  if (
    activateAndRevealWorkspace(pane.worktreeId, {
      ...options,
      ...(hostId ? { executionHostId: hostId } : {})
    }) === false
  ) {
    return false
  }
  return activateStructuredAgentSessionTab({
    worktreeId: pane.worktreeId,
    tabId: tab.id,
    target,
    flashPane: true
  })
}
