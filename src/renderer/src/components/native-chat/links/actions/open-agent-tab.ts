import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import {
  VIEW_TAB_KEY,
  AGENT_TAB_PREFIX
} from '../../../../../../shared/agent-conversations/agent-tab-link'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import {
  isTabOwnedByThisWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'

export async function openAgentTab(href: string): Promise<boolean> {
  let key: string
  try {
    key = decodeURIComponent(href.slice(AGENT_TAB_PREFIX.length))
  } catch {
    return false
  }
  const state = useAppStore.getState()
  const sessionId = chatPaneKeySessionId(key)
  const viewId = key.startsWith(VIEW_TAB_KEY) ? key.slice(VIEW_TAB_KEY.length) : null
  if (sessionId || viewId) {
    const matches = Object.values(state.unifiedTabsByWorktree).flatMap((tabs) =>
      tabs.filter((tab) =>
        sessionId
          ? tab.contentType === 'agent-session' && tab.entityId === sessionId
          : tab.id === viewId && ['browser', 'editor', 'diff'].includes(tab.contentType)
      )
    )
    const tab = matches[0]
    if (!tab || matches.length !== 1) {
      return false
    }
    const ref = workspaceRefForRenderer(
      tab.worktreeId,
      tab.executionHostId ?? findKnownWorktreeById(state, tab.worktreeId)?.hostId
    )
    if (!isTabOwnedByThisWindow(tab.worktreeId, tab.id, ref.hostId)) {
      return (await window.api.ownership?.select(ref, { focus: true, tabId: tab.id }))?.ok === true
    }
    if (
      activateAndRevealWorkspace(tab.worktreeId, {
        providesInitialSurface: true,
        executionHostId: ref.hostId
      }) === false
    ) {
      return false
    }
    if (viewId) {
      const current = useAppStore.getState()
      current.focusGroup(tab.worktreeId, tab.groupId)
      current.activateTab(tab.id, { worktreeId: tab.worktreeId })
      return true
    }
    return activateStructuredAgentSessionTab({
      worktreeId: tab.worktreeId,
      tabId: tab.id,
      flashPane: true
    })
  }
  const pane = parsePaneKey(key)
  if (!pane) {
    return false
  }
  const owners = Object.keys(state.tabsByWorktree).filter((id) =>
    state.tabsByWorktree[id]?.some((tab) => tab.id === pane.tabId)
  )
  const worktreeId = owners[0]
  if (!worktreeId || owners.length !== 1) {
    return false
  }
  const ref = workspaceRefForRenderer(worktreeId, findKnownWorktreeById(state, worktreeId)?.hostId)
  if (!isTabOwnedByThisWindow(worktreeId, pane.tabId, ref.hostId)) {
    return (
      (
        await window.api.ownership?.select(ref, {
          focus: true,
          tabId: pane.tabId,
          leafId: pane.leafId
        })
      )?.ok === true
    )
  }
  return revealTerminalPane({
    worktreeId,
    tabId: pane.tabId,
    leafId: pane.leafId,
    executionHostId: ref.hostId,
    requireOwnedPane: true
  })
}
