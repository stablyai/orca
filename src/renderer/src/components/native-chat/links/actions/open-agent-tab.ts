import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { AGENT_TAB_PREFIX } from '../../../../../../shared/agent-conversations/agent-tab-link'
import { chatPaneKeySessionId } from '../../../../../../shared/agent-session/view/chat-pane-address'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

export function openAgentTab(href: string): boolean {
  let key: string
  try {
    key = decodeURIComponent(href.slice(AGENT_TAB_PREFIX.length))
  } catch {
    return false
  }
  const state = useAppStore.getState()
  const sessionId = chatPaneKeySessionId(key)
  if (sessionId) {
    const matches = Object.values(state.unifiedTabsByWorktree).flatMap((tabs) =>
      tabs.filter((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)
    )
    const tab = matches[0]
    if (
      !tab ||
      matches.length !== 1 ||
      activateAndRevealWorkspace(tab.worktreeId, { providesInitialSurface: true }) === false
    ) {
      return false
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
  const layout = state.terminalLayoutsByTabId[pane.tabId]
  if (
    !(layout?.root
      ? collectLayoutLeafIdsInOrder(layout.root).includes(pane.leafId)
      : layout?.ptyIdsByLeafId?.[pane.leafId])
  ) {
    return false
  }
  return revealTerminalPane({
    worktreeId,
    tabId: pane.tabId,
    leafId: pane.leafId,
    executionHostId: null
  })
}
