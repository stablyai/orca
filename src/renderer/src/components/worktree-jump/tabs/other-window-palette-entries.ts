import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { OtherWindowTabOverview } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { buildPaletteTabDocument } from '../../../../../shared/palette-match/tab-document'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { Worktree } from '../../../../../shared/worktree/types'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  buildSearchableBrowserPageDocument,
  type SearchableBrowserPage
} from '@/lib/browser/palette/browser-palette-search'
import { SIMULATOR_TYPE_SEARCH_ALIASES } from '@/lib/simulator/search/simulator-palette-search'
import type { SearchableSimulatorTab } from '@/lib/simulator/search/simulator-palette-search-types'
import {
  TERMINAL_TYPE_SEARCH_ALIASES,
  type SearchableWorkspaceTab,
  type WorkspaceTabContentType
} from '@/lib/workspace/search/tabs/workspace-tab-search-types'
import {
  getPaletteWorktreeIdentity,
  isPaletteCurrentWorktree,
  resolvePaletteRepoForWorktree
} from '@/lib/workspace/search/palette-repo-resolution'
import {
  resolveWorktreeBranchLabel,
  resolveWorktreeDisplayName
} from '@/lib/workspace/display/worktree-default-display-name'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'

export type BuildOtherWindowPaletteEntriesArgs = {
  readonly overview: readonly OtherWindowTabOverview[]
  readonly resolveWorktree: (
    worktreeId: string,
    executionHostId?: ExecutionHostId
  ) => Worktree | undefined
  readonly repoMap: ReadonlyMap<string, { displayName?: string | null }>
  readonly repoMapByHostIdentity?: ReadonlyMap<string, { displayName?: string | null }>
  readonly worktreeOrder: ReadonlyMap<string, number>
  readonly activeWorktreeId: string | null
  readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
  readonly localWorkspaceTabIds: ReadonlySet<string>
  readonly localBrowserWorkspaceIds: ReadonlySet<string>
  readonly localSimulatorTabIds: ReadonlySet<string>
}

export function buildOtherWindowPaletteEntries({
  overview,
  resolveWorktree,
  repoMap,
  repoMapByHostIdentity,
  worktreeOrder,
  activeWorktreeId,
  activeWorkspaceExecutionHostId,
  localWorkspaceTabIds,
  localBrowserWorkspaceIds,
  localSimulatorTabIds
}: BuildOtherWindowPaletteEntriesArgs): {
  readonly workspaceTabs: SearchableWorkspaceTab[]
  readonly browserPages: SearchableBrowserPage[]
  readonly simulatorTabs: SearchableSimulatorTab[]
} {
  const workspaceTabs: SearchableWorkspaceTab[] = []
  const browserPages: SearchableBrowserPage[] = []
  const simulatorTabs: SearchableSimulatorTab[] = []
  if (overview.length === 0) {
    return { workspaceTabs, browserPages, simulatorTabs }
  }
  const thisKey = currentWindowKey()
  overview.forEach((entry, index) => {
    if (entry.windowKey === thisKey) {
      return
    }
    const worktree = resolveWorktree(entry.workspaceKey, entry.hostId)
    if (!worktree) {
      return
    }
    const repoName =
      resolvePaletteRepoForWorktree(worktree, repoMap, repoMapByHostIdentity)?.displayName ?? ''
    const worktreeName = resolveWorktreeDisplayName(worktree)
    const branch = resolveWorktreeBranchLabel(worktree)
    const worktreeSortIndex =
      worktreeOrder.get(getPaletteWorktreeIdentity(worktree)) ??
      worktreeOrder.get(worktree.id) ??
      Number.MAX_SAFE_INTEGER
    const isCurrentWorktree = isPaletteCurrentWorktree(
      worktree,
      activeWorktreeId,
      activeWorkspaceExecutionHostId
    )
    const tabKey = `${entry.hostId}|${entry.tabId}`

    if (entry.contentType === 'browser') {
      const browserKey = `${entry.hostId}|${entry.entityId}`
      if (localBrowserWorkspaceIds.has(browserKey)) {
        return
      }
      const pageId = entry.pageId ?? entry.entityId
      const url = entry.url ?? ''
      const workspace: BrowserWorkspace = {
        id: entry.entityId,
        worktreeId: worktree.id,
        url,
        title: entry.title,
        loading: false,
        faviconUrl: entry.faviconUrl ?? null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: entry.createdAt
      }
      const page: BrowserPage = {
        id: pageId,
        workspaceId: entry.entityId,
        worktreeId: worktree.id,
        url,
        title: entry.title,
        loading: false,
        faviconUrl: entry.faviconUrl ?? null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: entry.createdAt
      }
      browserPages.push({
        page,
        workspace,
        worktree,
        repoName,
        worktreeSortIndex,
        executionHostId: entry.hostId,
        ownerWindowKey: entry.windowKey,
        unifiedTabId: entry.tabId,
        isCurrentPage: false,
        isCurrentWorktree,
        lastActiveAt: entry.lastFocusedAt ?? entry.createdAt,
        lastFocusedAt: entry.lastFocusedAt,
        document: buildSearchableBrowserPageDocument({ page, workspace, worktree, repoName })
      })
      return
    }

    if (entry.contentType === 'simulator') {
      if (localSimulatorTabIds.has(tabKey)) {
        return
      }
      const tab: Tab = {
        id: entry.tabId,
        entityId: entry.entityId,
        groupId: entry.groupId,
        worktreeId: worktree.id,
        executionHostId: entry.hostId,
        contentType: 'simulator',
        label: entry.title,
        customLabel: null,
        color: null,
        sortOrder: index,
        createdAt: entry.createdAt,
        ...(entry.lastFocusedAt !== undefined ? { lastFocusedAt: entry.lastFocusedAt } : {})
      }
      simulatorTabs.push({
        tab,
        worktree,
        repoName,
        worktreeSortIndex,
        ownerWindowKey: entry.windowKey,
        isCurrentTab: false,
        isCurrentWorktree,
        document: buildPaletteTabDocument({
          id: entry.tabId,
          title: entry.title,
          secondaryTexts: [],
          worktreeName,
          branch,
          repoName,
          typeAliases: SIMULATOR_TYPE_SEARCH_ALIASES
        })
      })
      return
    }

    if (localWorkspaceTabIds.has(tabKey)) {
      return
    }
    const contentType: WorkspaceTabContentType = entry.contentType
    const tab: Tab & { contentType: WorkspaceTabContentType } = {
      id: entry.tabId,
      entityId: entry.entityId,
      groupId: entry.groupId,
      worktreeId: worktree.id,
      executionHostId: entry.hostId,
      contentType,
      label: entry.title,
      customLabel: null,
      color: null,
      sortOrder: index,
      createdAt: entry.createdAt,
      ...(entry.lastFocusedAt !== undefined ? { lastFocusedAt: entry.lastFocusedAt } : {}),
      ...(entry.agentSessionAgent ? { agentSessionAgent: entry.agentSessionAgent } : {})
    }
    const secondaryText = entry.secondaryText ?? ''
    const secondarySearchTexts = [
      ...(secondaryText ? [secondaryText] : []),
      ...(entry.filePath && entry.filePath !== secondaryText ? [entry.filePath] : [])
    ]
    const typeAliases =
      contentType === 'terminal'
        ? TERMINAL_TYPE_SEARCH_ALIASES
        : contentType === 'agent-session'
          ? (['chat'] as const)
          : undefined
    workspaceTabs.push({
      tab,
      worktree,
      repoName,
      worktreeSortIndex,
      groupSortIndex: 999,
      tabSortIndex: index,
      title: entry.title,
      secondaryText,
      titleSearchText: entry.title,
      secondarySearchTexts,
      ...(typeAliases ? { typeSearchAliases: typeAliases } : {}),
      document: buildPaletteTabDocument({
        id: entry.tabId,
        title: entry.title,
        secondaryTexts: secondaryText ? [secondaryText] : [],
        ...(entry.filePath ? { containerSecondaryTexts: [entry.filePath] } : {}),
        worktreeName,
        branch,
        repoName,
        ...(typeAliases ? { typeAliases } : {})
      }),
      agentMetadata: [],
      occupantAgent:
        contentType === 'agent-session'
          ? (agentTypeToIconAgent(entry.agentSessionAgent) ??
            (entry.agentSessionAgent && entry.agentSessionAgent !== 'unknown'
              ? entry.agentSessionAgent
              : null))
          : null,
      ownerWindowKey: entry.windowKey,
      isCurrentTab: false,
      isCurrentWorktree
    })
  })
  return { workspaceTabs, browserPages, simulatorTabs }
}
