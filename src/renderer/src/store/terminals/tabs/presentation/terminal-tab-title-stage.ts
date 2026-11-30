import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../../types'

export type TitleState = Pick<
  AppState,
  | 'activeWorktreeId'
  | 'runtimePaneTitlesByTabId'
  | 'runtimePaneTitleAuthoritativeRevisionByTabId'
  | 'settings'
  | 'sortEpoch'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

export type TitlePatch = Partial<
  Pick<
    AppState,
    | 'runtimePaneTitlesByTabId'
    | 'runtimePaneTitleAuthoritativeRevisionByTabId'
    | 'sortEpoch'
    | 'tabsByWorktree'
    | 'unifiedTabsByWorktree'
  >
>

export type TitleUpdateResult = {
  patch: TitlePatch | null
  runtimeGraphChanged: boolean
}

export type OwnerStage = {
  tabs: TerminalTab[]
  tabsChanged: boolean
  tabIndexesById: Map<string, number[]>
  unifiedTabs: Tab[]
  unifiedTabsChanged: boolean
  unifiedIndexByTabId: Map<string, number>
}

export function getOwnerStage(
  state: TitleState,
  stages: Map<string, OwnerStage>,
  worktreeId: string
): OwnerStage {
  const existing = stages.get(worktreeId)
  if (existing) {
    return existing
  }
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const unifiedTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const tabIndexesById = new Map<string, number[]>()
  for (let index = 0; index < tabs.length; index += 1) {
    const tabId = tabs[index].id
    const indexes = tabIndexesById.get(tabId)
    if (indexes) {
      indexes.push(index)
    } else {
      tabIndexesById.set(tabId, [index])
    }
  }
  const unifiedIndexByTabId = new Map<string, number>()
  for (let index = 0; index < unifiedTabs.length; index += 1) {
    const tab = unifiedTabs[index]
    if (tab.contentType === 'terminal' && !unifiedIndexByTabId.has(tab.entityId)) {
      unifiedIndexByTabId.set(tab.entityId, index)
    }
  }
  const stage: OwnerStage = {
    tabs,
    tabsChanged: false,
    tabIndexesById,
    unifiedTabs,
    unifiedTabsChanged: false,
    unifiedIndexByTabId
  }
  stages.set(worktreeId, stage)
  return stage
}

export function updateStageTabs(
  stage: OwnerStage,
  indexes: readonly number[],
  update: (tab: TerminalTab) => TerminalTab
): void {
  if (!stage.tabsChanged) {
    stage.tabs = [...stage.tabs]
    stage.tabsChanged = true
  }
  for (const index of indexes) {
    stage.tabs[index] = update(stage.tabs[index])
  }
}

export function updateStageUnifiedLabel(
  stage: OwnerStage,
  tabId: string,
  key: 'generatedLabel' | 'label',
  value: string
): void {
  const index = stage.unifiedIndexByTabId.get(tabId)
  if (index === undefined || stage.unifiedTabs[index]?.[key] === value) {
    return
  }
  if (!stage.unifiedTabsChanged) {
    stage.unifiedTabs = [...stage.unifiedTabs]
    stage.unifiedTabsChanged = true
  }
  stage.unifiedTabs[index] = { ...stage.unifiedTabs[index], [key]: value }
}
