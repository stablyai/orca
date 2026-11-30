import { deriveGeneratedTabTitle } from '../../../../../../shared/agent-status/presentation/agent-tab-title'
import { tabHasProtectedTitle } from '../../../../../../shared/agent-status/presentation/agent-generated-tab-title-rules'
import { getDecorativeTitleGateKey } from '../../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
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
  updates: readonly TerminalTabTitleUpdate[]
): TitleUpdateResult {
  let ownerByTabId: ReadonlyMap<string, string> | null = null
  const getOwnerWorktreeId = (tabId: string): string | undefined => {
    ownerByTabId ??= getTerminalTabOwners(state.tabsByWorktree)
    return ownerByTabId.get(tabId)
  }
  const stages = new Map<string, OwnerStage>()
  let stagedPaneTitlesByTabId: Map<string, Record<number, string>> | null = null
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
      const currentByPane =
        stagedPaneTitlesByTabId?.get(tabId) ?? state.runtimePaneTitlesByTabId[tabId]
      const prevPaneTitle = currentByPane?.[paneId]
      if (
        prevPaneTitle !== title &&
        (prevPaneTitle === undefined ||
          getDecorativeTitleGateKey(prevPaneTitle, prevPaneTitle) !== getNextGateKey())
      ) {
        paneChanged = true
        stagedPaneTitlesByTabId ??= new Map()
        stagedPaneTitlesByTabId.set(
          tabId,
          currentByPane ? { ...currentByPane, [paneId]: title } : { [paneId]: title }
        )
        paneClassificationChanged =
          detectAgentStatusFromTitle(prevPaneTitle ?? '') !== detectAgentStatusFromTitle(title)
      }
    }

    let tabDecorativeMatch = false
    let tabChanged = false
    if (updateTabTitle) {
      const ownerWorktreeId = getOwnerWorktreeId(tabId)
      if (ownerWorktreeId) {
        const stage = getOwnerStage(state, stages, ownerWorktreeId)
        const tabIndexes = stage.tabIndexesById.get(tabId)
        const currentTab = tabIndexes ? stage.tabs[tabIndexes[0]] : undefined
        if (currentTab && tabIndexes) {
          const nextTitle = title.trim() || getFallbackTabTitle(currentTab)
          const sameDecorativeKey =
            currentTab.title === nextTitle ||
            getDecorativeTitleGateKey(currentTab.title, currentTab.title) ===
              (nextTitle === title
                ? getNextGateKey()
                : getDecorativeTitleGateKey(nextTitle, nextTitle))
          if (sameDecorativeKey) {
            tabDecorativeMatch = true
            updateStageUnifiedLabel(stage, tabId, 'label', currentTab.title)
          } else {
            updateStageUnifiedLabel(stage, tabId, 'label', nextTitle)
            tabChanged = true
            updateStageTabs(stage, tabIndexes, (tab) => ({
              ...tab,
              title: nextTitle,
              defaultTitle:
                tab.defaultTitle ??
                (/^Terminal \d+$/.test(tab.title) ? tab.title : undefined) ??
                (/^Terminal \d+$/.test(nextTitle) ? nextTitle : undefined)
            }))
            if (ownerWorktreeId !== state.activeWorktreeId) {
              sortEpochBumped = true
            }
          }
        }
      }
    }

    if (paneClassificationChanged && !tabDecorativeMatch) {
      const ownerWorktreeId = getOwnerWorktreeId(tabId)
      if (ownerWorktreeId && ownerWorktreeId !== state.activeWorktreeId) {
        sortEpochBumped = true
      }
    }

    if (update.syncRuntimeGraph === true && (paneChanged || tabChanged)) {
      runtimeGraphChanged = true
    }
  }

  return finishTitleStages(state, stages, {
    stagedPaneTitlesByTabId,
    sortEpochIncrement: sortEpochBumped ? 1 : 0,
    runtimeGraphChanged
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
