import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../../types'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import { adoptTerminalTabOwnerMetadataOnlyBuckets } from '../../ownership/terminal-tab-owner-index'
import { buildUpdatedPaneTitleAuthoritativeRevisions } from './renderer-owned-pane-title'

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

export type LiveTitleUpdates = {
  paneTitles?: Map<string, Record<number, string> | undefined>
  terminalTitles?: Map<string, string | undefined>
  tabLabels?: Map<string, string | undefined>
}

export type TitleUpdateResult = {
  patch: TitlePatch | null
  runtimeGraphChanged: boolean
  liveUpdates?: LiveTitleUpdates | null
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

export function finishTitleStages(
  state: TitleState,
  stages: Map<string, OwnerStage>,
  options: {
    stagedPaneTitlesByTabId?: Map<string, Record<number, string>> | null
    paneTitleAuthoritativeWritesByTabId?: Map<string, Map<number, boolean>> | null
    sortEpochIncrement?: number
    runtimeGraphChanged?: boolean
    liveUpdates?: LiveTitleUpdates | null
  } = {}
): TitleUpdateResult {
  const {
    stagedPaneTitlesByTabId = null,
    paneTitleAuthoritativeWritesByTabId = null,
    sortEpochIncrement = 0,
    liveUpdates = null
  } = options
  const tabsChanged = [...stages.values()].some((stage) => stage.tabsChanged)
  const unifiedTabsChanged = [...stages.values()].some((stage) => stage.unifiedTabsChanged)
  const paneTitlesChanged = stagedPaneTitlesByTabId !== null && stagedPaneTitlesByTabId.size > 0
  if (!tabsChanged && !unifiedTabsChanged && !paneTitlesChanged) {
    return {
      patch: null,
      runtimeGraphChanged: false,
      ...(liveUpdates ? { liveUpdates } : {})
    }
  }
  const patch: TitlePatch = {}
  const stageEntries = [...stages]
  if (paneTitlesChanged && stagedPaneTitlesByTabId) {
    const nextAuthoritativeRevisions = buildUpdatedPaneTitleAuthoritativeRevisions(
      state.runtimePaneTitleAuthoritativeRevisionByTabId,
      paneTitleAuthoritativeWritesByTabId
    )
    if (nextAuthoritativeRevisions) {
      patch.runtimePaneTitleAuthoritativeRevisionByTabId = nextAuthoritativeRevisions
    }
    patch.runtimePaneTitlesByTabId = replaceRecordEntries(
      state.runtimePaneTitlesByTabId,
      stagedPaneTitlesByTabId.entries()
    )
  }
  if (tabsChanged) {
    patch.tabsByWorktree = replaceTabBuckets(
      state.tabsByWorktree,
      stageEntries.flatMap(([worktreeId, stage]) =>
        stage.tabsChanged ? [[worktreeId, stage.tabs] as const] : []
      )
    )
  }
  if (unifiedTabsChanged) {
    patch.unifiedTabsByWorktree = replaceTabBuckets(
      state.unifiedTabsByWorktree,
      stageEntries.flatMap(([worktreeId, stage]) =>
        stage.unifiedTabsChanged ? [[worktreeId, stage.unifiedTabs] as const] : []
      )
    )
  }
  if (sortEpochIncrement > 0) {
    patch.sortEpoch = state.sortEpoch + sortEpochIncrement
  }
  if (patch.tabsByWorktree) {
    adoptTerminalTabOwnerMetadataOnlyBuckets(
      state.tabsByWorktree,
      patch.tabsByWorktree,
      stages.keys()
    )
  }
  return {
    patch,
    runtimeGraphChanged: options.runtimeGraphChanged ?? tabsChanged,
    ...(liveUpdates ? { liveUpdates } : {})
  }
}
