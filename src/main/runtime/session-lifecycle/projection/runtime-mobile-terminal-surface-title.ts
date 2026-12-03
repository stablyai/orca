import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { resolvePaneHeaderTitle } from '../../../../shared/agent-status/presentation/pane-header-title'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { resolveTerminalTabTitle } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'

/** Titles the phone's terminal surfaces: a lone pane by the tab's ranking, a split pane by its own inputs. */
export function createRuntimeMobileTerminalSurfaceTitles(
  tabs: readonly RuntimeMobileSessionSnapshotTab[]
) {
  // The phone folds surfaces sharing a parent into one split; only those get per-pane headings.
  const seen = new Set<string>()
  const splitParentTabIds = new Set<string>()
  for (const tab of tabs) {
    if (tab.type === 'terminal') {
      if (seen.has(tab.parentTabId)) {
        splitParentTabIds.add(tab.parentTabId)
      }
      seen.add(tab.parentTabId)
    }
  }
  const isSplitPane = (tab: RuntimeMobileSessionTerminalTab): boolean =>
    splitParentTabIds.has(tab.parentTabId)
  return {
    isSplitPane,
    title: (
      tab: RuntimeMobileSessionTerminalTab,
      liveTitle: string,
      agentStatus: AgentStatusEntry | null | undefined,
      agentType: string | null
    ): string =>
      isSplitPane(tab)
        ? // The tab's own names would repeat the focused pane's title on every pane.
          resolvePaneHeaderTitle({
            userTitle: tab.parentLayout?.titlesByLeafId?.[tab.leafId],
            oscTitle: liveTitle,
            agentStatus: agentStatus ?? null,
            agentType,
            folderPath: tab.startupCwd
          }).title
        : // Preserve desktop ranking over fresher main titles; window emits generated names only while shown.
          resolveTerminalTabTitle({ ...tab, title: liveTitle }, true, liveTitle)
  }
}
