import {
  replaceTabBuckets,
  replaceRecordEntries
} from '@/store/record-transitions/keyed-record-transitions'
import { ensureKeyedStoreSync } from '@/store/keyed-subscriptions/keyed-store-sync'
import { liveTabTitleStoreFor } from '@/store/keyed-subscriptions/live-tab-title-store'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import {
  applyGeneratedTabTitleUpdates,
  applyTerminalTabTitleUpdates,
  type TerminalTabTitleUpdate
} from './terminal-tab-title-batch'
import {
  enqueueBatchedRuntimePaneTitleWrite,
  isBatchingRuntimePaneTitleWrites
} from './runtime-pane-title-batch-scope'
import { withoutEndedLaunch } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-launch'
import { clearPaneTitleAuthoritativeRevision } from './renderer-owned-pane-title'
import {
  adoptTerminalTabOwnerMetadataOnlyBuckets,
  getTerminalTabOwnerWorktreeId
} from '../../ownership/terminal-tab-owner-index'
import { getTabIdFromPaneKey } from '../../pty/terminal-pty-identities'
import type { TerminalSlice } from '../../terminal-state'
import { sameAiVaultSessionTitle } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { StoreApi } from 'zustand'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

export function createTerminalTabPresentationActions(
  set: AppStoreSet,
  get: AppStoreGet,
  api?: Pick<StoreApi<AppState>, 'getState' | 'subscribe'>
): Pick<
  TerminalSlice,
  | 'updateTabTitle'
  | 'updateTabTitles'
  | 'setAiVaultTabTitle'
  | 'setGeneratedTabTitleFromAgentPrompt'
  | 'setGeneratedTabTitlesFromAgentPrompts'
  | 'clearTabLaunchAgent'
  | 'setRuntimePaneTitle'
  | 'clearRuntimePaneTitle'
> {
  if (api) {
    ensureKeyedStoreSync(api)
  }
  const liveTitles = api ? liveTabTitleStoreFor(api) : null

  const updateTabTitles: TerminalSlice['updateTabTitles'] = (updates) => {
    if (updates.length === 0) {
      return
    }
    if (liveTitles) {
      // Compute once against current state so owner-index metadata adoption runs only on the committed map.
      const currentState = get()
      const initial = applyTerminalTabTitleUpdates(currentState, updates, liveTitles)
      if (!initial.patch) {
        if (initial.liveUpdates) {
          liveTitles.applyUpdates(initial.liveUpdates)
        }
        return
      }
      let committedLiveUpdates = initial.liveUpdates ?? null
      set((state) => {
        const result =
          state === currentState
            ? initial
            : applyTerminalTabTitleUpdates(state, updates, liveTitles)
        committedLiveUpdates = result.liveUpdates ?? null
        if (result.runtimeGraphChanged) {
          scheduleRuntimeGraphSync()
        }
        return result.patch ?? state
      })
      if (committedLiveUpdates) {
        liveTitles.applyUpdates(committedLiveUpdates)
      }
      return
    }
    set((state) => {
      const result = applyTerminalTabTitleUpdates(state, updates)
      if (result.runtimeGraphChanged) {
        scheduleRuntimeGraphSync()
      }
      return result.patch ?? state
    })
  }
  return {
    updateTabTitle: (tabId, title) => {
      updateTabTitles([{ tabId, title }])
    },
    updateTabTitles,
    setAiVaultTabTitle: (tabId, aiVaultTitle) => {
      set((s) => {
        const ownerWorktreeId = getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
        if (!ownerWorktreeId) {
          return s
        }
        const tabs = s.tabsByWorktree[ownerWorktreeId] ?? []
        const current = tabs.find((tab) => tab.id === tabId)
        if (!current || sameAiVaultSessionTitle(current.aiVaultTitle, aiVaultTitle)) {
          return s
        }
        const ownerTabs = tabs.map((tab) => (tab.id === tabId ? { ...tab, aiVaultTitle } : tab))
        const nextTabsByWorktree = replaceTabBuckets(s.tabsByWorktree, [
          [ownerWorktreeId, ownerTabs]
        ])
        const unifiedTabs = s.unifiedTabsByWorktree[ownerWorktreeId] ?? []
        const nextUnifiedTabs = unifiedTabs.map((tab) =>
          tab.contentType === 'terminal' && tab.entityId === tabId ? { ...tab, aiVaultTitle } : tab
        )
        adoptTerminalTabOwnerMetadataOnlyBuckets(s.tabsByWorktree, nextTabsByWorktree, [
          ownerWorktreeId
        ])
        scheduleRuntimeGraphSync()
        return {
          tabsByWorktree: nextTabsByWorktree,
          unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
            [ownerWorktreeId, nextUnifiedTabs]
          ])
        }
      })
    },
    setGeneratedTabTitleFromAgentPrompt: (paneKey, prompt, options) => {
      // setAgentStatus is frequent; derive only when enabled and this tab needs a generated title.
      const state = get()
      const tabId = getTabIdFromPaneKey(paneKey)
      if (!tabId || prompt.length === 0 || state.settings?.tabAutoGenerateTitle !== true) {
        return
      }
      const ownerWorktreeId = getTerminalTabOwnerWorktreeId(state.tabsByWorktree, tabId)
      if (!ownerWorktreeId) {
        return
      }
      const tabs = state.tabsByWorktree[ownerWorktreeId] ?? []
      const currentTab = tabs.find((tab) => tab.id === tabId)
      if (!currentTab || currentTab.customTitle?.trim() || currentTab.quickCommandLabel?.trim()) {
        return
      }
      const existingGeneratedTitle = currentTab.generatedTitle?.trim()
      if (existingGeneratedTitle && options?.replaceExistingGeneratedTitle !== true) {
        return
      }
      set((latestState) => {
        const result = applyGeneratedTabTitleUpdates(latestState, [{ paneKey, prompt, options }])
        if (result.runtimeGraphChanged) {
          scheduleRuntimeGraphSync()
        }
        return result.patch ?? latestState
      })
    },
    setGeneratedTabTitlesFromAgentPrompts: (updates) => {
      if (updates.length === 0) {
        return
      }
      set((state) => {
        const result = applyGeneratedTabTitleUpdates(state, updates)
        if (result.runtimeGraphChanged) {
          scheduleRuntimeGraphSync()
        }
        return result.patch ?? state
      })
    },
    clearTabLaunchAgent: (tabId, leafId) => {
      set((s) => {
        const ownerWorktreeId = getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
        if (!ownerWorktreeId) {
          return s
        }
        const tabs = s.tabsByWorktree[ownerWorktreeId] ?? []
        const tabIndex = tabs.findIndex((t) => t.id === tabId)
        const currentTab = tabs[tabIndex]
        if (
          !currentTab ||
          (!currentTab.launchAgent && !(leafId && currentTab.launchAgentCopiesByLeafId?.[leafId]))
        ) {
          return s
        }
        const nextTabs = [...tabs]
        nextTabs[tabIndex] = withoutEndedLaunch(
          currentTab,
          leafId,
          s.terminalLayoutsByTabId[tabId]?.root?.type !== 'split'
        )
        scheduleRuntimeGraphSync()
        return {
          tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[ownerWorktreeId, nextTabs]])
        }
      })
    },
    setRuntimePaneTitle: (tabId, paneId, title, options) => {
      const update: TerminalTabTitleUpdate = {
        tabId,
        paneId,
        title,
        alsoTabTitle: options?.alsoTabTitle === true,
        ...(options?.rawTitle !== undefined ? { rawTitle: options.rawTitle } : {}),
        ...(options?.syncRuntimeGraph === true ? { syncRuntimeGraph: true } : {})
      }
      if (isBatchingRuntimePaneTitleWrites()) {
        enqueueBatchedRuntimePaneTitleWrite(updateTabTitles, update)
        return
      }
      updateTabTitles([update])
    },
    clearRuntimePaneTitle: (tabId, paneId) => {
      set((s) => {
        const baselineByPane = s.runtimePaneTitlesByTabId[tabId]
        const liveByPane = liveTitles?.paneTitles.get(tabId)
        const effectiveByPane = liveByPane ?? baselineByPane
        if (!effectiveByPane || !(paneId in effectiveByPane)) {
          return s
        }
        const prevTitle = effectiveByPane[paneId]
        const nextByPane = { ...effectiveByPane }
        delete nextByPane[paneId]
        const hasRemainingPanes = Object.keys(nextByPane).length > 0
        const nextAuthoritativeRevisions = clearPaneTitleAuthoritativeRevision(
          s.runtimePaneTitleAuthoritativeRevisionByTabId,
          tabId,
          paneId
        )
        // Clearing a classified title changes smart-sort’s verdict, like setRuntimePaneTitle.
        const hadClassification = detectAgentStatusFromTitle(prevTitle ?? '') !== null
        // Click-driven teardown must not re-rank active worktrees; skip orphaned owners too.
        const ownerWorktreeId = hadClassification
          ? getTerminalTabOwnerWorktreeId(s.tabsByWorktree, tabId)
          : null
        const isActive = ownerWorktreeId !== null && ownerWorktreeId === s.activeWorktreeId
        const shouldBump = hadClassification && ownerWorktreeId !== null && !isActive
        return {
          runtimePaneTitlesByTabId: replaceRecordEntries(s.runtimePaneTitlesByTabId, [
            [tabId, hasRemainingPanes ? nextByPane : null]
          ]),
          ...(nextAuthoritativeRevisions
            ? { runtimePaneTitleAuthoritativeRevisionByTabId: nextAuthoritativeRevisions }
            : {}),
          ...(shouldBump ? { sortEpoch: s.sortEpoch + 1 } : {})
        }
      })
    }
  }
}
