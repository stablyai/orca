import { useMemo } from 'react'
import { buildSearchableBrowserPages } from '@/lib/browser/palette/browser-palette-page-entries'
import type { SearchableBrowserPage } from '@/lib/browser/palette/browser-palette-search'
import { buildSearchableSimulatorTabs } from '@/lib/simulator/search/simulator-palette-search'
import type { SearchableSimulatorTab } from '@/lib/simulator/search/simulator-palette-search-types'
import type { SearchableWorkspaceTab } from '@/lib/workspace/search/tabs/workspace-tab-search-types'
import { createWorkspaceTabPaletteIndex } from '@/lib/workspace/search/tabs/workspace-tab-palette-index'
import type { WorktreeJumpPaletteOpenTabsInput } from './worktree-jump-palette-open-tabs-input'
import { buildWorktreePaletteItems } from './worktree-jump-palette-open-tab-items'
import { useWorktreeJumpPaletteTabMatches } from './use-worktree-jump-palette-tab-matches'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useTranslate } from '@/i18n/use-translate'
import { usePaletteLiveTitleUpdates } from './use-palette-live-title-updates'
import { useOtherWindowMergedPaletteEntries } from './use-other-window-tabs-overview'

const EMPTY_BROWSER_PAGE_ENTRIES: SearchableBrowserPage[] = []
const EMPTY_SIMULATOR_TAB_ENTRIES: SearchableSimulatorTab[] = []
const EMPTY_WORKSPACE_TAB_ENTRIES: SearchableWorkspaceTab[] = []

export function useWorktreeJumpPaletteOpenTabs({
  paletteStatusInputsActive,
  openSession,
  browserSortedWorktrees,
  workspaces,
  repoMap,
  repoByHostIdentity,
  worktreeOrder,
  browserTabsByWorktree,
  browserPagesByWorkspace,
  activeBrowserTabId,
  activeWorktreeId,
  activeWorkspaceExecutionHostId,
  activeTabType,
  unifiedTabsByWorktree,
  activeGroupIdByWorktree,
  groupsByWorktree,
  tabsByWorktree,
  openFiles,
  agentStatusByPaneKey,
  agentConversationsByPaneKey,
  sleepingAgentSessionsByPaneKey,
  activeTabId,
  activeTabIdByWorktree,
  activeFileId,
  activeFileIdByWorktree,
  activeTabTypeByWorktree,
  settings,
  terminalLayoutsByTabId,
  paneForegroundAgentByPaneKey,
  deferredQuery,
  parsedTabReference,
  paletteSearchContext,
  hasQuery,
  worktreeMatches,
  hidesPaletteWorkspace,
  resolveWorktree
}: WorktreeJumpPaletteOpenTabsInput) {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const chatNames = useStructuredChatTabNames()
  const liveTitleUpdates = usePaletteLiveTitleUpdates(paletteStatusInputsActive)
  const localBrowserPageEntries = useMemo<SearchableBrowserPage[]>(() => {
    if (!paletteStatusInputsActive) {
      return EMPTY_BROWSER_PAGE_ENTRIES
    }
    return buildSearchableBrowserPages({
      worktrees: browserSortedWorktrees,
      ownershipWorktrees: workspaces,
      repoMap,
      repoMapByHostIdentity: repoByHostIdentity,
      worktreeOrder,
      browserTabsByWorktree,
      browserPagesByWorkspace,
      activeBrowserTabId,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      activeTabType,
      unifiedTabsByWorktree
    })
  }, [
    paletteStatusInputsActive,
    activeBrowserTabId,
    activeTabType,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    workspaces,
    browserPagesByWorkspace,
    browserTabsByWorktree,
    browserSortedWorktrees,
    repoByHostIdentity,
    repoMap,
    unifiedTabsByWorktree,
    worktreeOrder
  ])
  const localSimulatorTabEntries = useMemo<SearchableSimulatorTab[]>(() => {
    if (!paletteStatusInputsActive) {
      return EMPTY_SIMULATOR_TAB_ENTRIES
    }
    return buildSearchableSimulatorTabs({
      worktrees: browserSortedWorktrees,
      ownershipWorktrees: workspaces,
      repoMap,
      repoMapByHostIdentity: repoByHostIdentity,
      worktreeOrder,
      unifiedTabsByWorktree,
      activeGroupIdByWorktree,
      groupsByWorktree,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      activeTabType
    })
  }, [
    paletteStatusInputsActive,
    activeGroupIdByWorktree,
    activeTabType,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    workspaces,
    browserSortedWorktrees,
    groupsByWorktree,
    repoByHostIdentity,
    repoMap,
    unifiedTabsByWorktree,
    worktreeOrder
  ])
  const buildWorkspaceTabEntries = useMemo(
    () => (paletteStatusInputsActive ? createWorkspaceTabPaletteIndex() : null),
    [paletteStatusInputsActive]
  )
  const localWorkspaceTabEntries = useMemo<SearchableWorkspaceTab[]>(
    () =>
      buildWorkspaceTabEntries
        ? buildWorkspaceTabEntries(
            {
              worktrees: browserSortedWorktrees,
              ownershipWorktrees: workspaces,
              repoMap,
              repoMapByHostIdentity: repoByHostIdentity,
              worktreeOrder,
              unifiedTabsByWorktree,
              tabsByWorktree,
              openFiles,
              agentStatusByPaneKey,
              sleepingAgentSessionsByPaneKey,
              activeGroupIdByWorktree,
              groupsByWorktree,
              activeWorktreeId,
              activeWorkspaceExecutionHostId,
              activeTabType,
              activeTabId,
              activeTabIdByWorktree,
              activeFileId,
              activeFileIdByWorktree,
              activeTabTypeByWorktree,
              generatedTitlesEnabled: settings?.tabAutoGenerateTitle === true,
              chatNames,
              terminalLayoutsByTabId,
              paneForegroundAgentByPaneKey,
              t
            },
            liveTitleUpdates.dirtyWorktrees
          )
        : EMPTY_WORKSPACE_TAB_ENTRIES,
    [
      buildWorkspaceTabEntries,
      activeFileId,
      activeFileIdByWorktree,
      activeGroupIdByWorktree,
      activeTabId,
      activeTabIdByWorktree,
      activeTabType,
      activeTabTypeByWorktree,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      workspaces,
      agentStatusByPaneKey,
      browserSortedWorktrees,
      chatNames,
      groupsByWorktree,
      openFiles,
      repoMap,
      repoByHostIdentity,
      settings?.tabAutoGenerateTitle,
      sleepingAgentSessionsByPaneKey,
      paneForegroundAgentByPaneKey,
      tabsByWorktree,
      terminalLayoutsByTabId,
      unifiedTabsByWorktree,
      worktreeOrder,
      liveTitleUpdates.dirtyWorktrees,
      t
    ]
  )
  const { browserPageEntries, simulatorTabEntries, workspaceTabEntries, otherWindowOverview } =
    useOtherWindowMergedPaletteEntries({
      session: paletteStatusInputsActive ? openSession : null,
      localBrowserPageEntries,
      localSimulatorTabEntries,
      localWorkspaceTabEntries,
      resolveWorktree,
      repoMap,
      repoMapByHostIdentity: repoByHostIdentity,
      worktreeOrder,
      activeWorktreeId,
      activeWorkspaceExecutionHostId
    })
  const terminalLookup = useMemo(
    () => ({
      tabsByWorktree,
      terminalLayoutsByTabId,
      agentStatusByPaneKey,
      agentConversationsByPaneKey,
      sleepingAgentSessionsByPaneKey
    }),
    [
      agentConversationsByPaneKey,
      agentStatusByPaneKey,
      sleepingAgentSessionsByPaneKey,
      tabsByWorktree,
      terminalLayoutsByTabId
    ]
  )
  const { browserItems, simulatorItems, workspaceTabItems, openTabItems } =
    useWorktreeJumpPaletteTabMatches({
      browserPageEntries,
      simulatorTabEntries,
      workspaceTabEntries,
      otherWindowOverview,
      deferredQuery,
      parsedTabReference,
      paletteSearchContext,
      languageRevision,
      t,
      terminalLookup
    })
  const worktreeItems = useMemo(
    () =>
      buildWorktreePaletteItems({
        worktreeMatches,
        resolveWorktree,
        hidesPaletteWorkspace,
        hasQuery
      }),
    [hasQuery, hidesPaletteWorkspace, resolveWorktree, worktreeMatches]
  )
  return {
    browserPageEntries,
    simulatorTabEntries,
    workspaceTabEntries,
    otherWindowOverview,
    worktreeItems,
    browserItems,
    simulatorItems,
    workspaceTabItems,
    openTabItems
  }
}

export type WorktreeJumpPaletteOpenTabs = ReturnType<typeof useWorktreeJumpPaletteOpenTabs>
