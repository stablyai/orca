import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  applyPlainShellDisambiguation,
  generatedTitleAppliesToLeaf,
  disambiguatePlainShellTabTitles
} from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import {
  readCanonicalPtyOwnersForLegacyRows,
  resolveCanonicalPtyClaim
} from '../../../../shared/workspace-layout/terminal-topology/legacy-terminal-row-claims'
import {
  cloneTerminalLayoutSnapshot,
  collectPersistedTerminalLeafIds,
  deriveHeadlessLegacyTerminalLeafId,
  isPersistedTerminalLeafActive
} from './mobile-session-layout-projection'

function resolveFallbackActiveTabId(
  session: WorkspaceSessionState,
  localSession?: WorkspaceSessionState | null
): string | null {
  return localSession?.activeTabId ?? session.activeTabId
}

/** Match the window Loader: remove legacy rows wholly absorbed by tab-bar tabs and move their selection. */
function withoutAbsorbedLegacyRows(
  worktreeId: string,
  persistedTabs: readonly TerminalTab[],
  session: WorkspaceSessionState,
  fallbackActiveTabId: string | null
): { rows: TerminalTab[]; selection: WorkspaceSessionState } {
  const canonical = readCanonicalPtyOwnersForLegacyRows(session, worktreeId, persistedTabs)
  if (!canonical) {
    // The projection sorts its copy, never the stored rows.
    return { rows: [...persistedTabs], selection: session }
  }
  const canonicalTabIdByAbsorbedTabId = new Map<string, string>()
  const rows = persistedTabs.filter((row) => {
    const claim = resolveCanonicalPtyClaim(session, row, canonical)
    if (claim.kind === 'subsumed') {
      canonicalTabIdByAbsorbedTabId.set(row.id, claim.canonicalTabId)
    }
    return claim.kind !== 'subsumed'
  })
  const activeTabId = session.activeTabIdByWorktree?.[worktreeId] ?? fallbackActiveTabId
  const followed = activeTabId ? canonicalTabIdByAbsorbedTabId.get(activeTabId) : undefined
  const selection = followed
    ? {
        ...session,
        activeTabIdByWorktree: { ...session.activeTabIdByWorktree, [worktreeId]: followed }
      }
    : session
  return { rows, selection }
}

export function buildHeadlessMobileSessionTerminalTabs(
  worktreeId: string,
  persistedTabs: readonly TerminalTab[],
  session: WorkspaceSessionState,
  generatedTitlesEnabled = false,
  localSession?: WorkspaceSessionState | null
): RuntimeMobileSessionTerminalTab[] {
  const fallbackActiveTabId = resolveFallbackActiveTabId(session, localSession)
  const { rows, selection } = withoutAbsorbedLegacyRows(
    worktreeId,
    persistedTabs,
    session,
    fallbackActiveTabId
  )
  const leafIdsForTab = (tabId: string) => {
    const ids = collectPersistedTerminalLeafIds(session.terminalLayoutsByTabId?.[tabId])
    return ids.length > 0 ? ids : [deriveHeadlessLegacyTerminalLeafId(tabId)]
  }
  const disambiguatedTitles = disambiguatePlainShellTabTitles(
    rows,
    generatedTitlesEnabled,
    (tab) => {
      const ids = leafIdsForTab(tab.id)
      return ids.length === 1 ? ids[0] : undefined
    }
  )
  return rows
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    .flatMap((tab, index) => {
      const layout = session.terminalLayoutsByTabId?.[tab.id]
      const leafIds = leafIdsForTab(tab.id)
      // Tab-wide names and launch identity apply only to sole panes, matching window publications.
      const tabWide = leafIds.length === 1
      return leafIds.flatMap((leafId) => {
        const ptyId = layout?.ptyIdsByLeafId?.[leafId] ?? (leafIds.length === 1 ? tab.ptyId : null)
        const fallbackTitle = tab.defaultTitle?.trim() || `Terminal ${index + 1}`
        const paneTitle = layout?.titlesByLeafId?.[leafId]?.trim()
        // A split pane's heading comes from its own rename; the tab's name would repeat on every pane.
        const showGeneratedTitle =
          tabWide && generatedTitlesEnabled && generatedTitleAppliesToLeaf(tab, leafId)
        const title = tabWide
          ? applyPlainShellDisambiguation(
              { ...tab, title: paneTitle || tab.title?.trim() },
              showGeneratedTitle,
              disambiguatedTitles.get(tab.id),
              fallbackTitle
            )
          : paneTitle || 'Terminal'
        return [
          {
            type: 'terminal' as const,
            id: `${tab.id}::${leafId}`,
            parentTabId: tab.id,
            leafId,
            title,
            customTitle: tab.customTitle?.trim() || null,
            ...(tabWide && tab.quickCommandLabel?.trim()
              ? { quickCommandLabel: tab.quickCommandLabel.trim() }
              : {}),
            ...(tabWide && tab.aiVaultTitle?.title.trim()
              ? { aiVaultTitle: tab.aiVaultTitle }
              : {}),
            ...(showGeneratedTitle && tab.generatedTitle?.trim()
              ? { generatedTitle: tab.generatedTitle.trim() }
              : {}),
            ...(ptyId ? { ptyId } : {}),
            ...(tab.startupCwd ? { startupCwd: tab.startupCwd } : {}),
            ...(tabWide && tab.launchAgent ? { launchAgent: tab.launchAgent } : {}),
            ...(layout ? { parentLayout: cloneTerminalLayoutSnapshot(layout) } : {}),
            ...(tab.color != null ? { color: tab.color } : {}),
            ...(tab.isPinned ? { isPinned: true } : {}),
            ...(tab.viewMode ? { viewMode: tab.viewMode } : {}),
            isActive: isPersistedTerminalLeafActive(
              selection,
              worktreeId,
              tab.id,
              leafId,
              layout,
              fallbackActiveTabId
            )
          }
        ]
      })
    })
}
