import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppViewExternalStore } from '../retained-views/app-state-view'
import type { PaneForegroundAgentEntry } from '../slices/agent-status/pane-authority/pane-foreground-agent'
import { getAppLiveTabTitleStore, readLiveRuntimePaneTitlesRecord } from './live-tab-title-store'
import { getAppPaneForegroundAgentStore } from './pane-foreground-agent-store'
import type { AppState } from '../types'

const subscribeNothing = (): (() => void) => () => {}
const EMPTY_PANE_TITLES: Readonly<Record<number, string>> = Object.freeze({})

export function useLiveRuntimePaneTitles(
  tabId: string | null | undefined,
  baseline?: Record<number, string>
): Readonly<Record<number, string>> {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.paneTitles.subscribeKey(tabId, listener) : subscribeNothing(),
    [store, tabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () =>
      tabId ? (store?.paneTitles.get(tabId) ?? baseline ?? EMPTY_PANE_TITLES) : EMPTY_PANE_TITLES,
    () => baseline ?? EMPTY_PANE_TITLES
  )
}

export function useLiveTerminalTabTitle(
  tabId: string | null | undefined,
  baselineTitle: string
): string {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.terminalTitles.subscribeKey(tabId, listener) : subscribeNothing(),
    [store, tabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () => (tabId ? (store?.terminalTitles.get(tabId) ?? baselineTitle) : baselineTitle),
    () => baselineTitle
  )
}

export function useLiveTabLabel(tabId: string | null | undefined, baselineLabel: string): string {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.tabLabels.subscribeKey(tabId, listener) : subscribeNothing(),
    [store, tabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () => (tabId ? (store?.tabLabels.get(tabId) ?? baselineLabel) : baselineLabel),
    () => baselineLabel
  )
}

export function useLiveTabTitlesVersion(enabled = true): number {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled && store ? store.subscribeAny(() => listener()) : subscribeNothing(),
    [store, enabled]
  )
  return useSyncExternalStore(
    subscribe,
    () => (enabled && store ? store.getVersion() : 0),
    () => 0
  )
}

export function useLiveRuntimePaneTitlesRecord(
  baseline: AppState['runtimePaneTitlesByTabId'],
  enabled = true
): AppState['runtimePaneTitlesByTabId'] {
  const version = useLiveTabTitlesVersion(enabled)
  return useMemo(
    () => (enabled ? readLiveRuntimePaneTitlesRecord(baseline) : baseline),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- version invalidates merged pane titles while enabled.
    [baseline, enabled, version]
  )
}

export function useLivePaneForegroundAgent(
  paneKey: string | null | undefined,
  baselineEntry?: PaneForegroundAgentEntry
): PaneForegroundAgentEntry | undefined {
  const store = getAppPaneForegroundAgentStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && paneKey ? store.entries.subscribeKey(paneKey, listener) : subscribeNothing(),
    [store, paneKey]
  )
  return useAppViewExternalStore(
    subscribe,
    () => {
      if (!paneKey) {
        return undefined
      }
      if (store?.entries.has(paneKey)) {
        return store.entries.get(paneKey) ?? undefined
      }
      return baselineEntry
    },
    () => (paneKey ? baselineEntry : undefined)
  )
}

export function useLivePaneForegroundAgentTabVersion(tabId: string | null | undefined): number {
  const store = getAppPaneForegroundAgentStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.subscribeTabVersion(tabId, listener) : subscribeNothing(),
    [store, tabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () => (store && tabId ? store.getTabVersion(tabId) : 0),
    () => 0
  )
}

export function useLivePaneForegroundAgentsVersion(enabled = true): number {
  const store = getAppPaneForegroundAgentStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled && store ? store.entries.subscribeAny(() => listener()) : subscribeNothing(),
    [store, enabled]
  )
  return useSyncExternalStore(
    subscribe,
    () => (enabled && store ? store.getVersion() : 0),
    () => 0
  )
}
