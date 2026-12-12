import { useMemo } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { groupedBy } from '../../../../../shared/collections/grouped-by'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { useAppStore } from '../../../store/index'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'

type TabGroupAppState = ReturnType<typeof useAppStore.getState>

export type TabGroupWorktreeSnapshot = {
  groups: readonly TabGroup[]
  groupTabs: Tab[]
  terminalTabs: readonly TerminalTab[]
  browserTabs: readonly BrowserWorkspace[]
  expandedPaneByTabId: TabGroupAppState['expandedPaneByTabId']
  terminalLayoutsByTabId: NonNullable<TabGroupAppState['terminalLayoutsByTabId']>
  generatedTabTitlesEnabled: boolean
  mobileEmulatorEnabled: boolean
}

export type GroupEditorItem = OpenFile & { tabId: string }
export type GroupBrowserItem = BrowserWorkspace & { tabId: string }
export type GroupAgentSessionItem = Tab & { contentType: 'agent-session' }

type TerminalTabItem = TerminalTab & { unifiedTabId: string }

const EMPTY_GROUP_TABS: Tab[] = []
const EMPTY_EDITOR_ITEMS: GroupEditorItem[] = []
const EMPTY_EXPANDED_PANE_BY_TAB_ID: TabGroupAppState['expandedPaneByTabId'] = {}
const EMPTY_TERMINAL_LAYOUTS_BY_TAB_ID: NonNullable<TabGroupAppState['terminalLayoutsByTabId']> = {}
const tabsByGroup = new WeakMap<readonly Tab[], Map<string, Tab[]>>()

function createScopedGroupRecordSelector<V>(empty: Record<string, V>) {
  let lastSource: Record<string, V> | undefined
  let lastTabs: readonly Tab[] | undefined
  let scoped: Record<string, V> = empty
  let scopedCount = 0

  return (tabs: readonly Tab[], source: Record<string, V> | undefined): Record<string, V> => {
    const resolved = source ?? empty
    if (resolved === lastSource && tabs === lastTabs) {
      return scoped
    }
    lastSource = resolved
    lastTabs = tabs
    let changed = false
    let nextCount = 0
    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i]
      if (tab.contentType !== 'terminal') {
        continue
      }
      const id = tab.entityId
      const val = resolved[id]
      if (val !== undefined) {
        nextCount += 1
        if (scoped[id] !== val) {
          changed = true
        }
      } else if (scoped[id] !== undefined) {
        changed = true
      }
    }
    if (!changed && nextCount === scopedCount) {
      return scoped
    }
    if (nextCount === 0) {
      scoped = empty
      scopedCount = 0
      return scoped
    }
    const next: Record<string, V> = {}
    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i]
      if (tab.contentType !== 'terminal') {
        continue
      }
      const id = tab.entityId
      const val = resolved[id]
      if (val !== undefined) {
        next[id] = val
      }
    }
    scoped = next
    scopedCount = nextCount
    return scoped
  }
}

function tabsForGroup(tabs: readonly Tab[], groupId: string): Tab[] {
  let index = tabsByGroup.get(tabs)
  if (!index) {
    index = groupedBy(tabs, (tab) => tab.groupId)
    tabsByGroup.set(tabs, index)
  }
  return index.get(groupId) ?? EMPTY_GROUP_TABS
}

function createTabIndex<T extends { id: string }>() {
  const indexes = new WeakMap<readonly T[], Map<string, T>>()
  return (tabs: readonly T[]) => {
    let index = indexes.get(tabs)
    if (!index) {
      index = new Map(tabs.map((tab) => [tab.id, tab]))
      indexes.set(tabs, index)
    }
    return index
  }
}

// Shell identity lives on the terminal record so icons survive default-shell changes.
const indexTerminalTabs = createTabIndex<TerminalTab>()
const indexBrowserTabs = createTabIndex<BrowserWorkspace>()

export function createTabGroupItemSelectors(worktreeId: string, groupId: string) {
  let lastBucket: readonly Tab[] | undefined
  let groupTabs = EMPTY_GROUP_TABS
  let lastEditorGroupTabs = EMPTY_GROUP_TABS
  let editorTabs = EMPTY_GROUP_TABS
  let lastOpenFiles: TabGroupAppState['openFiles'] | undefined
  let lastResolvedFiles: OpenFile[] = []
  let editorItems = EMPTY_EDITOR_ITEMS

  const selectGroupTabs = (state: Pick<TabGroupAppState, 'unifiedTabsByWorktree'>) => {
    const bucket = state.unifiedTabsByWorktree[worktreeId]
    if (bucket !== lastBucket) {
      lastBucket = bucket
      const tabs = bucket ? tabsForGroup(bucket, groupId) : EMPTY_GROUP_TABS
      if (tabs.length !== groupTabs.length || tabs.some((tab, index) => tab !== groupTabs[index])) {
        groupTabs = tabs
      }
    }
    return groupTabs
  }

  const selectEditorItems = (
    state: Pick<TabGroupAppState, 'unifiedTabsByWorktree' | 'openFiles'>
  ) => {
    const tabs = selectGroupTabs(state)
    if (tabs !== lastEditorGroupTabs) {
      lastEditorGroupTabs = tabs
      editorTabs = tabs.filter((tab) => isEditorTabContentType(tab.contentType))
      lastOpenFiles = undefined
    }
    if (editorTabs.length === 0) {
      if (lastResolvedFiles.length > 0) {
        lastResolvedFiles = []
      }
      editorItems = EMPTY_EDITOR_ITEMS
      return editorItems
    }
    const files = state.openFiles
    if (files !== lastOpenFiles) {
      lastOpenFiles = files
      const byId = openFileIndex(files)
      const nextFiles: OpenFile[] = []
      const nextTabs: Tab[] = []
      for (const tab of editorTabs) {
        const file = byId.get(tab.entityId)
        if (file) {
          nextFiles.push(file)
          nextTabs.push(tab)
        }
      }
      // Keep the cached editorItems reference when edits only touched files outside this group.
      const unchanged =
        nextFiles.length === lastResolvedFiles.length &&
        nextFiles.length === editorItems.length &&
        nextFiles.every(
          (file, index) =>
            file === lastResolvedFiles[index] &&
            editorItems[index].tabId === nextTabs[index].id &&
            editorItems[index].isPreview === nextTabs[index].isPreview
        )
      if (!unchanged) {
        lastResolvedFiles = nextFiles
        editorItems = nextFiles.map((file, index) => ({
          ...file,
          isPreview: nextTabs[index].isPreview,
          tabId: nextTabs[index].id
        }))
      }
    }
    return editorItems
  }

  const scopeExpandedPane = createScopedGroupRecordSelector(EMPTY_EXPANDED_PANE_BY_TAB_ID)
  const scopeTerminalLayouts = createScopedGroupRecordSelector(EMPTY_TERMINAL_LAYOUTS_BY_TAB_ID)

  const selectExpandedPaneByTabId = (
    state: Pick<TabGroupAppState, 'unifiedTabsByWorktree' | 'expandedPaneByTabId'>
  ) => scopeExpandedPane(selectGroupTabs(state), state.expandedPaneByTabId)

  const selectTerminalLayoutsByTabId = (
    state: Pick<TabGroupAppState, 'unifiedTabsByWorktree' | 'terminalLayoutsByTabId'>
  ) => scopeTerminalLayouts(selectGroupTabs(state), state.terminalLayoutsByTabId)

  return {
    selectGroupTabs,
    selectEditorItems,
    selectExpandedPaneByTabId,
    selectTerminalLayoutsByTabId
  }
}

export function useTabGroupItemProjections({
  groupId,
  worktreeId,
  worktreeState
}: {
  groupId: string
  worktreeId: string
  worktreeState: TabGroupWorktreeSnapshot
}) {
  const group = useMemo(
    () => worktreeState.groups.find((item) => item.id === groupId) ?? null,
    [groupId, worktreeState.groups]
  )
  const { groupTabs } = worktreeState
  const activeItemId = group?.activeTabId ?? null
  const activeTab = groupTabs.find((item) => item.id === activeItemId) ?? null
  const terminalTabById = indexTerminalTabs(worktreeState.terminalTabs)
  const browserTabById = indexBrowserTabs(worktreeState.browserTabs)
  const groupTabById = useMemo(() => new Map(groupTabs.map((item) => [item.id, item])), [groupTabs])

  const terminalTabs = useMemo<TerminalTabItem[]>(
    () =>
      groupTabs
        .filter((item) => item.contentType === 'terminal')
        .map((item) => {
          const terminalTab = terminalTabById.get(item.entityId)
          return {
            id: item.entityId,
            unifiedTabId: item.id,
            ptyId: terminalTab?.ptyId ?? null,
            worktreeId,
            // Keep the raw live title; the strip resolves display names while agent identity reads the raw title.
            title: item.label || terminalTab?.title || '',
            defaultTitle: terminalTab?.defaultTitle,
            quickCommandLabel: terminalTab?.quickCommandLabel ?? item.quickCommandLabel ?? null,
            generatedTitle: terminalTab?.generatedTitle ?? item.generatedLabel ?? null,
            // Why: the strip re-resolves this title; without the session title the first-prompt title wins.
            aiVaultTitle: item.aiVaultTitle ?? terminalTab?.aiVaultTitle ?? null,
            customTitle: item.customLabel ?? terminalTab?.customTitle ?? null,
            color: item.color ?? terminalTab?.color ?? null,
            sortOrder: item.sortOrder,
            createdAt: item.createdAt,
            generation: terminalTab?.generation,
            shellOverride: terminalTab?.shellOverride,
            startupCwd: terminalTab?.startupCwd,
            // Why: rebuilt from the unified-tab model, so copy store-only launchAgent or the provider icon is missing until the first hook.
            launchAgent: terminalTab?.launchAgent,
            parentSessionId: terminalTab?.parentSessionId,
            parentSessionTitle: terminalTab?.parentSessionTitle,
            parentSessionKeepOpen: terminalTab?.parentSessionKeepOpen,
            pendingActivationSpawn: terminalTab?.pendingActivationSpawn
          }
        }),
    [groupTabs, terminalTabById, worktreeId]
  )

  const browserItems = useMemo<GroupBrowserItem[]>(
    () =>
      groupTabs
        .filter((item) => item.contentType === 'browser')
        .map((item) => {
          const bt = browserTabById.get(item.entityId)
          return bt ? { ...bt, tabId: item.id } : null
        })
        .filter((item): item is GroupBrowserItem => item !== null),
    [browserTabById, groupTabs]
  )

  const agentSessionItems = useMemo<GroupAgentSessionItem[]>(
    () =>
      groupTabs.filter(
        (item): item is GroupAgentSessionItem => item.contentType === 'agent-session'
      ),
    [groupTabs]
  )

  const tabBarOrder = useMemo(
    () =>
      (group?.tabOrder ?? []).map((itemId) => {
        const item = groupTabById.get(itemId)
        if (!item) {
          return itemId
        }
        return item.contentType === 'terminal' || item.contentType === 'browser'
          ? item.entityId
          : item.id
      }),
    [group, groupTabById]
  )

  return {
    group,
    groupTabs,
    activeTab,
    terminalTabs,
    browserItems,
    agentSessionItems,
    tabBarOrder
  }
}
