import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { extractFolderTitle } from '../../../../shared/agent-status/presentation/plain-shell-title'
import { resolvePaneHeaderTitle } from '../../../../shared/agent-status/presentation/pane-header-title'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeSyncedTab } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  disambiguatePlainShellTabTitles,
  parsePlainShellFolderLabelOrdinal,
  parseTerminalDefaultOrdinal,
  resolveTerminalTabTitle,
  type PlainShellDisambiguationTab
} from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'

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
  const isSplitPane = (tab: { parentTabId: string }): boolean =>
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
    },
    /** Apply display-only per-worktree disambiguation ("orca", "orca · 2", …) to unsplit plain-shell tabs. */
    disambiguate: (
      worktreeId: string,
      projectedTabs: RuntimeMobileSessionClientTab[],
      syncedTabs: ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
    ): RuntimeMobileSessionClientTab[] => {
      const snapshotById = new Map<string, RuntimeMobileSessionTerminalTab>()
      for (const tab of tabs) {
        if (tab.type === 'terminal') {
          snapshotById.set(tab.id, tab)
        }
      }
      const candidates: PlainShellDisambiguationTab[] = []
      const folderById = new Map<string, string>()
      projectedTabs.forEach((tab, index) => {
        if (tab.type !== 'terminal' || isSplitPane(tab)) {
          return
        }
        const snapshotTab = snapshotById.get(tab.id)
        if (
          tab.customTitle?.trim() ||
          snapshotTab?.quickCommandLabel?.trim() ||
          snapshotTab?.aiVaultTitle?.title.trim() ||
          snapshotTab?.generatedTitle?.trim() ||
          tab.launchAgent ||
          (tab.agentStatus && tab.agentStatus.state !== 'done')
        ) {
          return
        }
        const folderPath = tab.startupCwd ?? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
        const folderTitle = extractFolderTitle(folderPath)
        if (!folderTitle) {
          return
        }
        const projectedMatch = parsePlainShellFolderLabelOrdinal(tab.title, folderTitle)
        if (!projectedMatch.matches) {
          return
        }
        const syncedTitle = syncedTabs.get(tab.parentTabId)?.title
        const ordinalHint =
          projectedMatch.ordinal ??
          parseTerminalDefaultOrdinal(snapshotTab?.title) ??
          parsePlainShellFolderLabelOrdinal(snapshotTab?.title, folderTitle).ordinal ??
          parseTerminalDefaultOrdinal(syncedTitle) ??
          parsePlainShellFolderLabelOrdinal(syncedTitle, folderTitle).ordinal
        folderById.set(tab.id, folderTitle)
        candidates.push({
          id: tab.id,
          createdAt: index,
          title: '',
          defaultTitle: ordinalHint !== null ? `Terminal ${ordinalHint}` : undefined,
          startupCwd: tab.startupCwd,
          worktreeId
        })
      })
      if (candidates.length === 0) {
        return projectedTabs
      }
      const disambiguated = disambiguatePlainShellTabTitles(candidates, true)
      return projectedTabs.map((tab) => {
        if (tab.type !== 'terminal') {
          return tab
        }
        const folderTitle = folderById.get(tab.id)
        if (!folderTitle) {
          return tab
        }
        const nextTitle = disambiguated.get(tab.id)?.label ?? folderTitle
        return nextTitle === tab.title ? tab : { ...tab, title: nextTitle }
      })
    }
  }
}
