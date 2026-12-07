import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type {
  Tab,
  WorkspaceVisibleTabType
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  applyPlainShellDisambiguation,
  type PlainShellDisambiguatedLabel
} from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { normalizeRelativePath } from '../../../../../shared/file-access/cross-platform-path'
import { getPathDecoration } from '../../../../../shared/git/status/git-path-decoration'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { DropIndicator } from '../strip/drop-indicator'
import { reconcileTabOrder } from '../../../lib/workspace/tabs/order/reconcile-tab-order'
import { resolveTabIndicatorEdges } from '../../tab-group/drag/tab-insertion'
import type { HoveredTabInsertion } from '../../tab-group/drag/tab-insertion'

export type TabBarItem =
  | {
      type: 'terminal'
      id: string
      unifiedTabId: string
      isPinned: boolean
      data: TerminalTab & { unifiedTabId?: string }
    }
  | {
      type: 'editor'
      id: string
      unifiedTabId: string
      isPinned: boolean
      data: OpenFile & { tabId?: string }
    }
  | {
      type: 'browser'
      id: string
      unifiedTabId: string
      isPinned: boolean
      data: BrowserWorkspace & { tabId?: string }
    }
  | { type: 'simulator'; id: string; unifiedTabId: string; isPinned: boolean; data: Tab }
  /** A bot group's room, drawn from its unified tab alone like the simulator. */
  | { type: 'room'; id: string; unifiedTabId: string; isPinned: boolean; data: Tab }
  /** A plugin panel placed in a tab, drawn from its unified tab alone like a room. */
  | { type: 'plugin-panel'; id: string; unifiedTabId: string; isPinned: boolean; data: Tab }
  | {
      type: 'agent-session'
      id: string
      unifiedTabId: string
      isPinned: boolean
      data: Tab & { contentType: 'agent-session' }
    }

/** The terminal tab as the strip shows it: its title resolved against the generated-titles setting. */
export function resolveTerminalItemTab(
  tab: TerminalTab & { unifiedTabId?: string },
  generatedTitlesEnabled: boolean,
  disambiguated?: PlainShellDisambiguatedLabel
): TerminalTab & { unifiedTabId?: string } {
  return {
    ...tab,
    title: applyPlainShellDisambiguation(tab, generatedTitlesEnabled, disambiguated, tab.title)
  }
}

export function resolveEditorTabGitStatus(
  file: Pick<OpenFile, 'mode' | 'relativePath' | 'filePath'>,
  statusByRelativePath: Map<string, GitFileStatus>
): GitFileStatus | null {
  // Why: a virtual tab's relativePath is its title, which can collide with a real file's path.
  if (file.relativePath === 'All Changes' || isVirtualEditorFile(file)) {
    return null
  }
  // Git paths use '/'; only a Windows tab path's backslashes are separators.
  return getPathDecoration(
    statusByRelativePath,
    normalizeRelativePath(file.relativePath, file.filePath)
  )
}

export function createUnifiedTabLookup(tabs: readonly Tab[], groupId: string): Map<string, Tab> {
  const lookup = new Map<string, Tab>()
  for (const tab of tabs) {
    if (tab.groupId !== groupId) {
      continue
    }
    lookup.set(tab.id, tab)
    if (tab.contentType === 'terminal' || tab.contentType === 'browser') {
      lookup.set(tab.entityId, tab)
    }
  }
  return lookup
}

export function buildOrderedTabItems({
  tabBarOrder,
  terminalIds,
  editorFileIds,
  browserTabIds,
  simulatorTabIds,
  roomTabIds = [],
  pluginPanelTabIds = [],
  agentSessionTabIds,
  terminalMap,
  editorMap,
  browserMap,
  agentSessionMap,
  unifiedTabByVisibleId
}: {
  tabBarOrder?: string[]
  terminalIds: string[]
  editorFileIds: string[]
  browserTabIds: string[]
  simulatorTabIds: string[]
  roomTabIds?: string[]
  pluginPanelTabIds?: string[]
  agentSessionTabIds: string[]
  terminalMap: Map<string, TerminalTab & { unifiedTabId?: string }>
  editorMap: Map<string, OpenFile & { tabId?: string }>
  browserMap: Map<string, BrowserWorkspace & { tabId?: string }>
  agentSessionMap: Map<string, Tab & { contentType: 'agent-session' }>
  unifiedTabByVisibleId: Map<string, Tab>
}): TabBarItem[] {
  const ids = reconcileTabOrder(
    tabBarOrder,
    terminalIds,
    editorFileIds,
    browserTabIds,
    [...simulatorTabIds, ...roomTabIds, ...pluginPanelTabIds],
    agentSessionTabIds
  )
  const items: TabBarItem[] = []
  for (const id of ids) {
    const terminal = terminalMap.get(id)
    if (terminal) {
      const unifiedTab = unifiedTabByVisibleId.get(id)
      items.push({
        type: 'terminal',
        id,
        unifiedTabId: terminal.unifiedTabId ?? unifiedTab?.id ?? terminal.id,
        isPinned: unifiedTab?.isPinned === true,
        data: terminal
      })
      continue
    }
    const file = editorMap.get(id)
    if (file) {
      const unifiedTab = unifiedTabByVisibleId.get(id) ?? unifiedTabByVisibleId.get(file.id)
      items.push({
        type: 'editor',
        id,
        unifiedTabId: file.tabId ?? unifiedTab?.id ?? file.id,
        isPinned: unifiedTab?.isPinned === true,
        data: file
      })
      continue
    }
    const browserTab = browserMap.get(id)
    if (browserTab) {
      const unifiedTab = unifiedTabByVisibleId.get(id)
      items.push({
        type: 'browser',
        id,
        unifiedTabId: browserTab.tabId ?? unifiedTab?.id ?? browserTab.id,
        isPinned: unifiedTab?.isPinned === true,
        data: browserTab
      })
      continue
    }
    const recordless = unifiedTabByVisibleId.get(id)
    if (recordless?.contentType === 'simulator' || recordless?.contentType === 'room') {
      items.push({
        type: recordless.contentType,
        id,
        unifiedTabId: recordless.id,
        isPinned: recordless.isPinned === true,
        data: recordless
      })
      continue
    }
    if (recordless?.contentType === 'plugin-panel') {
      items.push({
        type: 'plugin-panel',
        id,
        unifiedTabId: recordless.id,
        isPinned: recordless.isPinned === true,
        data: recordless
      })
      continue
    }
    const agentSession = agentSessionMap.get(id)
    if (agentSession) {
      items.push({
        type: 'agent-session',
        id,
        unifiedTabId: agentSession.id,
        isPinned: agentSession.isPinned === true,
        data: agentSession
      })
    }
  }
  return items
}

export function buildTabDropIndicators(
  items: readonly TabBarItem[],
  insertion: HoveredTabInsertion | null
): Map<string, DropIndicator> {
  const indicators = new Map<string, DropIndicator>()
  for (const edge of resolveTabIndicatorEdges(
    items.map((item) => item.id),
    insertion
  )) {
    indicators.set(edge.visibleTabId, edge.side)
  }
  return indicators
}

export function findActiveVisibleTabId(
  items: readonly TabBarItem[],
  active: {
    activeTabId: string | null
    activeFileId?: string | null
    activeBrowserTabId?: string | null
    activeSimulatorTabId?: string | null
    activeTabType?: WorkspaceVisibleTabType
  }
): string | null {
  const activeItem = items.find((item) => {
    if (item.type === 'terminal') {
      return (
        (active.activeTabType === 'terminal' || active.activeTabType === 'simulator') &&
        item.id === active.activeTabId
      )
    }
    if (item.type === 'browser') {
      return active.activeTabType === 'browser' && item.id === active.activeBrowserTabId
    }
    if (item.type === 'simulator') {
      return active.activeTabType === 'simulator' && item.id === active.activeSimulatorTabId
    }
    if (item.type === 'agent-session' || item.type === 'room') {
      // Structured-chat callers pass their unified tab ID; the background terminal’s activeTabId cannot identify this item.
      return active.activeTabType === 'agent-session' && item.id === active.activeTabId
    }
    if (item.type === 'plugin-panel') {
      return active.activeTabType === 'agent-session' && item.id === active.activeTabId
    }
    return (
      (active.activeTabType === 'editor' || active.activeTabType === 'simulator') &&
      active.activeFileId === item.id
    )
  })
  return activeItem?.id ?? null
}
