import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { resolvePaneHeaderTitle } from '../../../../shared/agent-status/presentation/pane-header-title'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { resolveTerminalTabTitle } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'

const PLACEHOLDER_TITLE_RE = /^(?:terminal(?: \d+)?)?$/i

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
      pane: {
        worktreeId: string
        agentStatus: AgentStatusEntry | null | undefined
        agentType: string | null
        /** The pane's latest live title, which shows whether a finished agent handed back to the shell. */
        titleEvidence: string | null
      }
    ): string => {
      if (!isSplitPane(tab)) {
        // Preserve desktop ranking over fresher main titles; window emits generated names only while shown.
        return resolveTerminalTabTitle(
          { ...tab, worktreeId: pane.worktreeId, title: liveTitle },
          true,
          liveTitle
        )
      }
      // An agent that finished back to a shell no longer names the pane; the icon already shows a shell.
      const agentReleased =
        (pane.agentStatus?.state ?? 'done') === 'done' &&
        terminalTitleBlocksExplicitAgentStatus(pane.titleEvidence)
      // The tab's own names would repeat the focused pane's title on every pane.
      return resolvePaneHeaderTitle({
        userTitle: tab.parentLayout?.titlesByLeafId?.[tab.leafId],
        // A placeholder must not hide the status row's own terminal title.
        oscTitle: PLACEHOLDER_TITLE_RE.test(liveTitle.trim()) ? undefined : liveTitle,
        agentStatus: agentReleased ? null : (pane.agentStatus ?? null),
        agentType: agentReleased ? null : pane.agentType,
        folderPath: tab.startupCwd ?? splitWorktreeIdForFilesystem(pane.worktreeId)?.worktreePath
      }).title
    }
  }
}
