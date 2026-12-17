import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { resolveAgentRowMenuTab } from '../../workspace-actions/context-menu/agent-row-menu-target'

/** Closes the tab behind an agent row the way its tab's × does, keeping the pin and running-agent prompts. */
export function closeWorktreeAgentRow(worktreeId: string, agent: DashboardAgentRow): void {
  const tab = resolveAgentRowMenuTab(useAppStore.getState(), worktreeId, agent)
  if (tab) {
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId, tabId: tab.reference.unifiedTabId }
    })
  }
}

const hasSplitPanes = (layout: TerminalLayoutSnapshot | undefined): boolean =>
  collectLeafIds(layout?.root).length > 1

/** The row's close action, or undefined when the row has no tab of its own or shares a split tab with other panes. */
export function useWorktreeAgentRowClose(
  worktreeId: string,
  row: DashboardAgentRow | null | undefined
): ((agent: DashboardAgentRow) => void) | undefined {
  const ownTabId = row && row.rowSource !== 'subagent' ? row.tab.id : null
  // Closing a split tab would also stop the agents in its other panes.
  const split = useAppStoreEntry('terminalLayoutsByTabId', ownTabId, hasSplitPanes)
  const close = useCallback(
    (agent: DashboardAgentRow) => closeWorktreeAgentRow(worktreeId, agent),
    [worktreeId]
  )
  return ownTabId !== null && !split ? close : undefined
}
