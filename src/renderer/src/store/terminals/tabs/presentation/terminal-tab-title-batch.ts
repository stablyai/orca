import { deriveGeneratedTabTitle } from '../../../../../../shared/agent-status/presentation/agent-tab-title'
import { tabHasProtectedTitle } from '../../../../../../shared/agent-status/presentation/agent-generated-tab-title-rules'
import { getDecorativeTitleGateKey } from '../../../../../../shared/agent-status/title/agent-decorative-title-signature'
import {
  isTitleClassificationChanged,
  titleSemanticSignature
} from './terminal-tab-title-classification'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { LiveTabTitleStore } from '../../../keyed-subscriptions/live-tab-title-store'
import { getTerminalTabOwners } from '../../ownership/terminal-tab-owner-index'
import {
  finishTitleStages,
  getOwnerStage,
  updateStageTabs,
  updateStageUnifiedLabel,
  type OwnerStage,
  type TitleState,
  type TitleUpdateResult
} from './terminal-tab-title-stage'

export type RuntimePaneTitleOptions = {
  alsoTabTitle?: boolean
  rawTitle?: string
  /** Set true only for renderer-inferred clears main did not observe via OSC. */
  syncRuntimeGraph?: boolean
}

export type TerminalTabTitleUpdate = {
  tabId: string
  title: string
  paneId?: number
  alsoTabTitle?: boolean
  rawTitle?: string
  syncRuntimeGraph?: boolean
}

export type GeneratedTabTitleUpdate = {
  paneKey: string
  prompt: string
  options?: { replaceExistingGeneratedTitle?: boolean }
}

function getFallbackTabTitle(tab: TerminalTab): string {
  return (
    tab.customTitle?.trim() ||
    tab.quickCommandLabel?.trim() ||
    tab.defaultTitle?.trim() ||
    tab.title ||
    'Terminal 1'
  )
}

export function getTabIdFromPaneKey(paneKey: string): string | null {
  return parsePaneKey(paneKey)?.tabId ?? parseLegacyNumericPaneKey(paneKey)?.tabId ?? null
}

export function applyTerminalTabTitleUpdates(
  state: TitleState,
  updates: readonly TerminalTabTitleUpdate[],
  liveTitleStore?: LiveTabTitleStore | null
): TitleUpdateResult {
  let ownerByTabId: ReadonlyMap<string, string> | null = null
  const getOwnerWorktreeId = (tabId: string): string | undefined => {
    ownerByTabId ??= getTerminalTabOwners(state.tabsByWorktree)
    return ownerByTabId.get(tabId)
  }
  const stages = new Map<string, OwnerStage>()
  let stagedPaneTitlesByTabId: Map<string, Record<number, string>> | null = null
  let stagedTerminalTabIds: Set<string> | null = null
  let paneTitleAuthoritativeWritesByTabId: Map<string, Map<number, boolean>> | null = null
  let liveOnlyPaneTitlesByTabId: Map<string, Record<number, string> | undefined> | null = null
  let liveOnlyTerminalTitlesByTabId: Map<string, string | undefined> | null = null
  let liveOnlyTabLabelsByTabId: Map<string, string | undefined> | null = null
  let sortEpochBumped = false
  let runtimeGraphChanged = false

  for (const update of updates) {
    const { tabId, title, paneId, rawTitle } = update
    const updateTabTitle = paneId === undefined || update.alsoTabTitle === true
    let cachedNextGateKey: string | null = null
    const getNextGateKey = (): string => {
      cachedNextGateKey ??= getDecorativeTitleGateKey(rawTitle ?? title, title)
      return cachedNextGateKey
    }

    let paneChanged = false
    let paneClassificationChanged = false
    if (paneId !== undefined) {
      const baselineByPane = state.runtimePaneTitlesByTabId[tabId]
      const currentByPane =
        stagedPaneTitlesByTabId?.get(tabId) ??
        liveOnlyPaneTitlesByTabId?.get(tabId) ??
        (liveTitleStore?.paneTitles.get(tabId) as Record<number, string> | undefined) ??
        baselineByPane
      const prevPaneTitle = currentByPane?.[paneId]
      const isRendererOwnedClear = update.syncRuntimeGraph === true
      if (
        isRendererOwnedClear ||
        (prevPaneTitle !== title &&
          (prevPaneTitle === undefined ||
            getDecorativeTitleGateKey(prevPaneTitle, prevPaneTitle) !== getNextGateKey()))
      ) {
        paneChanged = true
        const nextByPane = currentByPane
          ? { ...currentByPane, [paneId]: title }
          : { [paneId]: title }
        paneClassificationChanged = isTitleClassificationChanged(prevPaneTitle ?? '', title)
        const paneSlotAdded =
          prevPaneTitle === undefined || !baselineByPane || !(paneId in baselineByPane)
        const hasAuthoritativeRevision =
          state.runtimePaneTitleAuthoritativeRevisionByTabId[tabId]?.[paneId] !== undefined
        const semanticChanged =
          paneClassificationChanged ||
          titleSemanticSignature(prevPaneTitle ?? '') !== titleSemanticSignature(title)
        const needsZustandPaneCommit =
          !liveTitleStore ||
          isRendererOwnedClear ||
          paneSlotAdded ||
          semanticChanged ||
          hasAuthoritativeRevision ||
          stagedPaneTitlesByTabId?.has(tabId) === true

        if (needsZustandPaneCommit) {
          stagedPaneTitlesByTabId ??= new Map()
          stagedPaneTitlesByTabId.set(tabId, nextByPane)
          if (liveTitleStore?.paneTitles.has(tabId)) {
            liveOnlyPaneTitlesByTabId ??= new Map()
            liveOnlyPaneTitlesByTabId.set(tabId, undefined)
          } else {
            liveOnlyPaneTitlesByTabId?.delete(tabId)
          }
          paneTitleAuthoritativeWritesByTabId ??= new Map()
          let tabWrites = paneTitleAuthoritativeWritesByTabId.get(tabId)
          if (!tabWrites) {
            tabWrites = new Map()
            paneTitleAuthoritativeWritesByTabId.set(tabId, tabWrites)
          }
          tabWrites.set(paneId, isRendererOwnedClear)
        } else {
          liveOnlyPaneTitlesByTabId ??= new Map()
          liveOnlyPaneTitlesByTabId.set(tabId, nextByPane)
        }
      }
    }

    let tabChanged = false
    if (updateTabTitle) {
      const ownerWorktreeId = getOwnerWorktreeId(tabId)
      if (ownerWorktreeId) {
        const stage = getOwnerStage(state, stages, ownerWorktreeId)
        const tabIndexes = stage.tabIndexesById.get(tabId)
        const currentTab = tabIndexes ? stage.tabs[tabIndexes[0]] : undefined
        if (currentTab && tabIndexes) {
          const livePendingTitle = liveOnlyTerminalTitlesByTabId?.get(tabId)
          const currentEffectiveTitle =
            livePendingTitle !== undefined
              ? livePendingTitle
              : stagedTerminalTabIds?.has(tabId)
                ? currentTab.title
                : (liveTitleStore?.terminalTitles.get(tabId) ?? currentTab.title)
          const nextTitle = title.trim() || getFallbackTabTitle(currentTab)
          const sameDecorativeKey =
            currentEffectiveTitle === nextTitle ||
            getDecorativeTitleGateKey(currentEffectiveTitle, currentEffectiveTitle) ===
              (nextTitle === title
                ? getNextGateKey()
                : getDecorativeTitleGateKey(nextTitle, nextTitle))
          if (sameDecorativeKey) {
            if (!liveTitleStore || !liveTitleStore.terminalTitles.has(tabId)) {
              updateStageUnifiedLabel(stage, tabId, 'label', currentTab.title)
            }
          } else {
            tabChanged = true
            const nextDefaultTitle =
              currentTab.defaultTitle ??
              (/^Terminal \d+$/.test(currentTab.title) ? currentTab.title : undefined) ??
              (/^Terminal \d+$/.test(nextTitle) ? nextTitle : undefined)
            const defaultTitleChanged = nextDefaultTitle !== currentTab.defaultTitle
            const tabClassificationChanged = isTitleClassificationChanged(
              currentEffectiveTitle,
              nextTitle
            )
            const tabSemanticChanged =
              tabClassificationChanged ||
              titleSemanticSignature(currentEffectiveTitle) !== titleSemanticSignature(nextTitle)
            const needsZustandTabCommit =
              !liveTitleStore ||
              update.syncRuntimeGraph === true ||
              defaultTitleChanged ||
              tabSemanticChanged

            if (needsZustandTabCommit) {
              stagedTerminalTabIds ??= new Set()
              stagedTerminalTabIds.add(tabId)
              if (liveTitleStore?.terminalTitles.has(tabId)) {
                liveOnlyTerminalTitlesByTabId ??= new Map()
                liveOnlyTerminalTitlesByTabId.set(tabId, undefined)
              } else {
                liveOnlyTerminalTitlesByTabId?.delete(tabId)
              }
              const unifiedIndex = stage.unifiedIndexByTabId.get(tabId)
              const unifiedTabId =
                unifiedIndex !== undefined ? stage.unifiedTabs[unifiedIndex]?.id : undefined
              if (unifiedTabId) {
                if (liveTitleStore?.tabLabels.has(unifiedTabId)) {
                  liveOnlyTabLabelsByTabId ??= new Map()
                  liveOnlyTabLabelsByTabId.set(unifiedTabId, undefined)
                } else {
                  liveOnlyTabLabelsByTabId?.delete(unifiedTabId)
                }
              }
              updateStageUnifiedLabel(stage, tabId, 'label', nextTitle)
              updateStageTabs(stage, tabIndexes, (tab) => ({
                ...tab,
                title: nextTitle,
                defaultTitle: nextDefaultTitle
              }))
              if (
                ownerWorktreeId !== state.activeWorktreeId &&
                (tabClassificationChanged || !liveTitleStore)
              ) {
                sortEpochBumped = true
              }
            } else {
              liveOnlyTerminalTitlesByTabId ??= new Map()
              liveOnlyTerminalTitlesByTabId.set(tabId, nextTitle)
              const unifiedIndex = stage.unifiedIndexByTabId.get(tabId)
              const unifiedTabId =
                unifiedIndex !== undefined ? stage.unifiedTabs[unifiedIndex]?.id : undefined
              if (unifiedTabId) {
                liveOnlyTabLabelsByTabId ??= new Map()
                liveOnlyTabLabelsByTabId.set(unifiedTabId, nextTitle)
              }
            }
          }
        }
      }
    }

    if (paneClassificationChanged) {
      const ownerWorktreeId = getOwnerWorktreeId(tabId)
      if (ownerWorktreeId && ownerWorktreeId !== state.activeWorktreeId) {
        sortEpochBumped = true
      }
    }

    if (update.syncRuntimeGraph === true && (paneChanged || tabChanged)) {
      runtimeGraphChanged = true
    }
  }

  const hasLiveUpdates =
    (liveOnlyPaneTitlesByTabId?.size ?? 0) > 0 ||
    (liveOnlyTerminalTitlesByTabId?.size ?? 0) > 0 ||
    (liveOnlyTabLabelsByTabId?.size ?? 0) > 0

  return finishTitleStages(state, stages, {
    stagedPaneTitlesByTabId,
    paneTitleAuthoritativeWritesByTabId,
    sortEpochIncrement: sortEpochBumped ? 1 : 0,
    runtimeGraphChanged,
    liveUpdates: hasLiveUpdates
      ? {
          ...(liveOnlyPaneTitlesByTabId?.size ? { paneTitles: liveOnlyPaneTitlesByTabId } : {}),
          ...(liveOnlyTerminalTitlesByTabId?.size
            ? { terminalTitles: liveOnlyTerminalTitlesByTabId }
            : {}),
          ...(liveOnlyTabLabelsByTabId?.size ? { tabLabels: liveOnlyTabLabelsByTabId } : {})
        }
      : null
  })
}

export function applyGeneratedTabTitleUpdates(
  state: TitleState,
  updates: readonly GeneratedTabTitleUpdate[]
): TitleUpdateResult {
  const ownerByTabId = getTerminalTabOwners(state.tabsByWorktree)
  if (state.settings?.tabAutoGenerateTitle !== true) {
    return { patch: null, runtimeGraphChanged: false }
  }
  const stages = new Map<string, OwnerStage>()
  for (const { paneKey, prompt, options } of updates) {
    const tabId = getTabIdFromPaneKey(paneKey)
    const ownerWorktreeId = tabId ? ownerByTabId.get(tabId) : undefined
    if (!tabId || !ownerWorktreeId || prompt.length === 0) {
      continue
    }
    const stage = getOwnerStage(state, stages, ownerWorktreeId)
    const tabIndexes = stage.tabIndexesById.get(tabId)
    const currentTab = tabIndexes ? stage.tabs[tabIndexes[0]] : undefined
    if (!currentTab || !tabIndexes || tabHasProtectedTitle(currentTab)) {
      continue
    }
    const existingGeneratedTitle = currentTab.generatedTitle?.trim()
    if (existingGeneratedTitle && options?.replaceExistingGeneratedTitle !== true) {
      continue
    }
    const generatedTitle = deriveGeneratedTabTitle(prompt)
    if (!generatedTitle || existingGeneratedTitle === generatedTitle) {
      continue
    }
    updateStageTabs(stage, tabIndexes, (tab) => ({ ...tab, generatedTitle }))
    updateStageUnifiedLabel(stage, tabId, 'generatedLabel', generatedTitle)
  }
  return finishTitleStages(state, stages)
}
