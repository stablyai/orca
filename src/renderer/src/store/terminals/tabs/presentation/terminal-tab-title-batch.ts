import { getDecorativeTitleGateKey } from '../../../../../../shared/agent-status/title/agent-decorative-title-signature'
import {
  isTitleClassificationChanged,
  titleSemanticSignature
} from './terminal-tab-title-classification'
import type { LiveTabTitleStore } from '../../../keyed-subscriptions/live-tab-title-store'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { getTerminalTabOwners } from '../../ownership/terminal-tab-owner-index'
import {
  finishTitleStages,
  getFallbackTabTitle,
  getOwnerStage,
  getTabIdFromPaneKey,
  stageGeneratedTabTitleUpdates,
  updateStageTabs,
  updateStageUnifiedLabel,
  type GeneratedTabTitleUpdate,
  type LiveTitleUpdates,
  type OwnerStage,
  type RuntimePaneTitleOptions,
  type TerminalTabTitleUpdate,
  type TitlePatch,
  type TitleState,
  type TitleUpdateResult
} from './terminal-tab-title-stage'

export {
  getTabIdFromPaneKey,
  type GeneratedTabTitleUpdate,
  type RuntimePaneTitleOptions,
  type TerminalTabTitleUpdate
}

function applyStagedTabBuckets(
  state: TitleState,
  patch: TitlePatch,
  stageEntries: readonly [string, OwnerStage][],
  tabsChanged: boolean,
  unifiedTabsChanged: boolean
): void {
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
}

/** Titles to write to the live store; undefined clears one the committed state now carries. */
type PendingLive<T> = Map<string, T | undefined> | null

type TitleBatch = {
  readonly state: TitleState
  readonly live: LiveTabTitleStore | null
  readonly ownerOf: (tabId: string) => string | undefined
  readonly stages: Map<string, OwnerStage>
  stagedPaneTitles: Map<string, Record<number, string>> | null
  stagedTerminalTabIds: Set<string> | null
  paneTitleAuthoritativeWrites: Map<string, Map<number, boolean>> | null
  livePaneTitles: PendingLive<Record<number, string>>
  liveTerminalTitles: PendingLive<string>
  liveTabLabels: PendingLive<string>
}

function setPendingLive<T>(pending: PendingLive<T>, id: string, title: T): PendingLive<T> {
  return (pending ?? new Map<string, T | undefined>()).set(id, title)
}

function clearPendingLive<T>(
  pending: PendingLive<T>,
  live: { has(id: string): boolean } | undefined,
  id: string
): PendingLive<T> {
  if (live?.has(id)) {
    return (pending ?? new Map<string, T | undefined>()).set(id, undefined)
  }
  pending?.delete(id)
  return pending
}

const lazyGateKey = (title: string, rawTitle: string): (() => string) => {
  let key: string | null = null
  return () => (key ??= getDecorativeTitleGateKey(rawTitle, title))
}

const NO_PANE_CHANGE = { changed: false, classificationChanged: false }

function applyPaneTitleUpdate(
  batch: TitleBatch,
  { tabId, title, syncRuntimeGraph }: TerminalTabTitleUpdate,
  paneId: number,
  nextGateKey: () => string
): { changed: boolean; classificationChanged: boolean } {
  const { state, live } = batch
  const baselineByPane = state.runtimePaneTitlesByTabId[tabId]
  const currentByPane =
    batch.stagedPaneTitles?.get(tabId) ??
    batch.livePaneTitles?.get(tabId) ??
    live?.paneTitles.get(tabId) ??
    baselineByPane
  const prevTitle = currentByPane?.[paneId]
  const isRendererOwnedClear = syncRuntimeGraph === true
  const looksChanged =
    prevTitle !== title &&
    (prevTitle === undefined || getDecorativeTitleGateKey(prevTitle, prevTitle) !== nextGateKey())
  if (!isRendererOwnedClear && !looksChanged) {
    return NO_PANE_CHANGE
  }
  const nextByPane = { ...currentByPane, [paneId]: title }
  const classificationChanged = isTitleClassificationChanged(prevTitle ?? '', title)
  const needsCommit =
    !live ||
    isRendererOwnedClear ||
    prevTitle === undefined ||
    !baselineByPane ||
    !(paneId in baselineByPane) ||
    classificationChanged ||
    titleSemanticSignature(prevTitle) !== titleSemanticSignature(title) ||
    state.runtimePaneTitleAuthoritativeRevisionByTabId[tabId]?.[paneId] !== undefined ||
    batch.stagedPaneTitles?.has(tabId) === true
  if (needsCommit) {
    batch.stagedPaneTitles ??= new Map()
    batch.stagedPaneTitles.set(tabId, nextByPane)
    batch.livePaneTitles = clearPendingLive(batch.livePaneTitles, live?.paneTitles, tabId)
    batch.paneTitleAuthoritativeWrites ??= new Map()
    const tabWrites = batch.paneTitleAuthoritativeWrites.get(tabId) ?? new Map<number, boolean>()
    batch.paneTitleAuthoritativeWrites.set(tabId, tabWrites.set(paneId, isRendererOwnedClear))
  } else {
    batch.livePaneTitles = setPendingLive(batch.livePaneTitles, tabId, nextByPane)
  }
  return { changed: true, classificationChanged }
}

/** The title this tab shows now, counting earlier updates in the batch. */
function shownTabTitle(batch: TitleBatch, tab: TerminalTab): string {
  const pending = batch.liveTerminalTitles?.get(tab.id)
  if (pending !== undefined) {
    return pending
  }
  return batch.stagedTerminalTabIds?.has(tab.id)
    ? tab.title
    : (batch.live?.terminalTitles.get(tab.id) ?? tab.title)
}

const numberedTitle = (title: string): string | undefined =>
  /^Terminal \d+$/.test(title) ? title : undefined

/** `bumpsSort`: a background workspace's tab changed in a way that can reorder the sidebar. */
function applyTabTitleUpdate(
  batch: TitleBatch,
  { tabId, title, syncRuntimeGraph }: TerminalTabTitleUpdate,
  nextGateKey: () => string
): { changed: boolean; bumpsSort: boolean } {
  const unchanged = { changed: false, bumpsSort: false }
  const { state, live } = batch
  const ownerWorktreeId = batch.ownerOf(tabId)
  if (!ownerWorktreeId) {
    return unchanged
  }
  const stage = getOwnerStage(state, batch.stages, ownerWorktreeId)
  const tabIndexes = stage.tabIndexesById.get(tabId)
  const currentTab = tabIndexes ? stage.tabs[tabIndexes[0]] : undefined
  if (!currentTab || !tabIndexes) {
    return unchanged
  }
  const shownTitle = shownTabTitle(batch, currentTab)
  const nextTitle = title.trim() || getFallbackTabTitle(currentTab)
  const looksSame =
    shownTitle === nextTitle ||
    getDecorativeTitleGateKey(shownTitle, shownTitle) ===
      (nextTitle === title ? nextGateKey() : getDecorativeTitleGateKey(nextTitle, nextTitle))
  if (looksSame) {
    if (!live?.terminalTitles.has(tabId)) {
      updateStageUnifiedLabel(stage, tabId, 'label', currentTab.title)
    }
    return unchanged
  }
  const defaultTitle =
    currentTab.defaultTitle ?? numberedTitle(currentTab.title) ?? numberedTitle(nextTitle)
  const classificationChanged = isTitleClassificationChanged(shownTitle, nextTitle)
  const needsCommit =
    !live ||
    syncRuntimeGraph === true ||
    defaultTitle !== currentTab.defaultTitle ||
    classificationChanged ||
    titleSemanticSignature(shownTitle) !== titleSemanticSignature(nextTitle)
  const unifiedIndex = stage.unifiedIndexByTabId.get(tabId)
  const unifiedTabId = unifiedIndex === undefined ? undefined : stage.unifiedTabs[unifiedIndex]?.id
  if (!needsCommit) {
    batch.liveTerminalTitles = setPendingLive(batch.liveTerminalTitles, tabId, nextTitle)
    if (unifiedTabId) {
      batch.liveTabLabels = setPendingLive(batch.liveTabLabels, unifiedTabId, nextTitle)
    }
    return { changed: true, bumpsSort: false }
  }
  batch.stagedTerminalTabIds ??= new Set()
  batch.stagedTerminalTabIds.add(tabId)
  batch.liveTerminalTitles = clearPendingLive(batch.liveTerminalTitles, live?.terminalTitles, tabId)
  if (unifiedTabId) {
    batch.liveTabLabels = clearPendingLive(batch.liveTabLabels, live?.tabLabels, unifiedTabId)
  }
  updateStageUnifiedLabel(stage, tabId, 'label', nextTitle)
  updateStageTabs(stage, tabIndexes, (tab) => ({ ...tab, title: nextTitle, defaultTitle }))
  return {
    changed: true,
    bumpsSort: ownerWorktreeId !== state.activeWorktreeId && (classificationChanged || !live)
  }
}

function pendingLiveUpdates({
  livePaneTitles,
  liveTerminalTitles,
  liveTabLabels
}: TitleBatch): LiveTitleUpdates | null {
  if (!livePaneTitles?.size && !liveTerminalTitles?.size && !liveTabLabels?.size) {
    return null
  }
  return {
    ...(livePaneTitles?.size ? { paneTitles: livePaneTitles } : {}),
    ...(liveTerminalTitles?.size ? { terminalTitles: liveTerminalTitles } : {}),
    ...(liveTabLabels?.size ? { tabLabels: liveTabLabels } : {})
  }
}

export function applyTerminalTabTitleUpdates(
  state: TitleState,
  updates: readonly TerminalTabTitleUpdate[],
  liveTitleStore?: LiveTabTitleStore | null
): TitleUpdateResult {
  let ownerByTabId: ReadonlyMap<string, string> | null = null
  const batch: TitleBatch = {
    state,
    live: liveTitleStore ?? null,
    ownerOf: (tabId) => (ownerByTabId ??= getTerminalTabOwners(state.tabsByWorktree)).get(tabId),
    stages: new Map(),
    stagedPaneTitles: null,
    stagedTerminalTabIds: null,
    paneTitleAuthoritativeWrites: null,
    livePaneTitles: null,
    liveTerminalTitles: null,
    liveTabLabels: null
  }
  let sortEpochBumped = false
  let runtimeGraphChanged = false

  for (const update of updates) {
    const { tabId, title, paneId, rawTitle } = update
    const nextGateKey = lazyGateKey(title, rawTitle ?? title)
    const pane =
      paneId === undefined
        ? NO_PANE_CHANGE
        : applyPaneTitleUpdate(batch, update, paneId, nextGateKey)
    const updatesTabTitle = paneId === undefined || update.alsoTabTitle === true
    const tab = updatesTabTitle ? applyTabTitleUpdate(batch, update, nextGateKey) : null
    if (tab?.bumpsSort) {
      sortEpochBumped = true
    }
    if (pane.classificationChanged) {
      const ownerWorktreeId = batch.ownerOf(tabId)
      if (ownerWorktreeId && ownerWorktreeId !== state.activeWorktreeId) {
        sortEpochBumped = true
      }
    }
    if (update.syncRuntimeGraph === true && (pane.changed || tab?.changed)) {
      runtimeGraphChanged = true
    }
  }

  return finishTitleStages(
    state,
    batch.stages,
    (patch, entries, tabsChanged, unifiedChanged) =>
      applyStagedTabBuckets(state, patch, entries, tabsChanged, unifiedChanged),
    {
      stagedPaneTitlesByTabId: batch.stagedPaneTitles,
      paneTitleAuthoritativeWritesByTabId: batch.paneTitleAuthoritativeWrites,
      sortEpochIncrement: sortEpochBumped ? 1 : 0,
      runtimeGraphChanged,
      liveUpdates: pendingLiveUpdates(batch)
    }
  )
}

export function applyGeneratedTabTitleUpdates(
  state: TitleState,
  updates: readonly GeneratedTabTitleUpdate[]
): TitleUpdateResult {
  if (state.settings?.tabAutoGenerateTitle !== true) {
    return { patch: null, runtimeGraphChanged: false }
  }
  const stages = new Map<string, OwnerStage>()
  stageGeneratedTabTitleUpdates(state, stages, updates)
  return finishTitleStages(state, stages, (patch, entries, tabsChanged, unifiedChanged) =>
    applyStagedTabBuckets(state, patch, entries, tabsChanged, unifiedChanged)
  )
}
