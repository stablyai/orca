import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getStructuredAgentSessionTabsByPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { chatPaneAddressTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { dismissStaleAgentRowByKey } from '../../../terminal-pane/agent-status/stale-agent-row'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'

export function useWorktreeAgentActivation(worktreeId: string, executionHostId?: ExecutionHostId) {
  return useCallback(
    (tabId: string, paneKey: string) =>
      activateWorktreeAgentPane(worktreeId, tabId, paneKey, executionHostId, {
        revealInSidebar: false
      }),
    [worktreeId, executionHostId]
  )
}

/** Open an agent's pane the way its sidebar row does, including before its tab hydrates.
 * A row passes revealInSidebar: false: it opens its own card, which is on screen. */
export function activateWorktreeAgentPane(
  worktreeId: string,
  tabId: string,
  paneKey: string,
  executionHostId?: ExecutionHostId,
  options?: { revealInSidebar?: boolean; focusExistingTabOnly?: boolean }
): boolean {
  const state = useAppStore.getState()
  const nativeTab = getStructuredAgentSessionTabsByPaneKey(state.unifiedTabsByWorktree).get(paneKey)
  // A row names a chat by its pane key's conversation address, not its tab id.
  if (
    nativeTab?.worktreeId === worktreeId &&
    (nativeTab.id === tabId || chatPaneAddressTabId(nativeTab.entityId) === tabId)
  ) {
    const target = structuredAgentSessionTargetForTab(state, nativeTab)
    const owner = structuredAgentSessionOwnerForTab(state, nativeTab)
    if (
      !target ||
      (executionHostId &&
        owner &&
        !isExecutionHostForWorktree(state, worktreeId, executionHostId, owner))
    ) {
      return false
    }
    if (
      activateAndRevealWorkspace(worktreeId, {
        ...options,
        notifyHostRuntime: options?.focusExistingTabOnly ? false : undefined,
        executionHostId: executionHostId ?? owner ?? undefined
      }) === false
    ) {
      return false
    }
    return activateStructuredAgentSessionTab({
      worktreeId,
      tabId: nativeTab.id,
      target,
      flashPane: true,
      notifyOwner: !options?.focusExistingTabOnly
    })
  }
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    // Legacy/malformed pane keys cannot resolve after replay; discard stale rows rather than guessing.
    console.warn('[WorktreeCardAgents] malformed paneKey, skipping pane focus', paneKey)
    dismissStaleAgentRowByKey(paneKey)
    return false
  }
  if (parsed.tabId !== tabId) {
    console.warn('[WorktreeCardAgents] paneKey tabId mismatch, dismissing row', {
      tabId,
      paneKey
    })
    dismissStaleAgentRowByKey(paneKey)
    return false
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  if (
    options?.focusExistingTabOnly &&
    !collectLayoutLeafIdsInOrder(layout?.root).includes(parsed.leafId)
  ) {
    return false
  }
  const terminalHost = getPtyExecutionHost(
    layout?.ptyIdsByLeafId?.[parsed.leafId] ?? state.ptyIdsByTabId[tabId]?.[0]
  )
  if (
    executionHostId &&
    terminalHost &&
    !isExecutionHostForWorktree(state, worktreeId, executionHostId, terminalHost)
  ) {
    return false
  }
  // Use shared activation for cross-repo reveal and navigation history.
  if (
    activateAndRevealWorkspace(worktreeId, {
      ...options,
      notifyHostRuntime: options?.focusExistingTabOnly ? false : undefined,
      executionHostId
    }) === false
  ) {
    return false
  }
  const tabs = useAppStore.getState().tabsByWorktree[worktreeId] ?? []
  if (tabs.some((t) => t.id === tabId)) {
    activateTabAndFocusPane(tabId, parsed.leafId, {
      ackPaneKeyOnSuccess: paneKey,
      flashFocusedPane: true,
      scrollToBottomIfOutputSinceLastView: true
    })
    if (!options?.focusExistingTabOnly) {
      activateTerminalTabOnOwner(worktreeId, tabId, parsed.leafId)
    }
    return true
  }
  if (
    activateStructuredAgentSessionTab({
      worktreeId,
      tabId,
      flashPane: true,
      notifyOwner: !options?.focusExistingTabOnly
    })
  ) {
    return true
  }
  if (options?.focusExistingTabOnly) {
    return false
  }
  const liveEntry = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  if (liveEntry?.worktreeId === worktreeId) {
    // Live worker status can precede tab hydration; retain the row and activate its owning terminal.
    activateTerminalTabOnOwner(worktreeId, tabId, parsed.leafId)
    return false
  }
  dismissStaleAgentRowByKey(paneKey)
  return false
}
