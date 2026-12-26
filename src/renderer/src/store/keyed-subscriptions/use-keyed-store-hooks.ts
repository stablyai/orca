import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStateView, useAppViewExternalStore } from '../retained-views/app-state-view'
import { subscribeAppStoreEntry } from '../use-app-store-keys'
import {
  getAppLiveTabTitleStore,
  readLiveRuntimePaneTitles,
  readLiveRuntimePaneTitlesRecord
} from './live-tab-title-store'
import type { AppState } from '../types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const EMPTY_PANE_TITLES: Record<number, string> = Object.freeze({})

export function useLiveRuntimePaneTitles(
  tabId: string | null | undefined,
  baseline?: Record<number, string>
): Record<number, string> {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.paneTitles.subscribeKey(tabId, listener) : subscribeToNothing(),
    [store, tabId]
  )
  return useAppViewExternalStore(
    subscribe,
    () =>
      tabId ? (store?.paneTitles.get(tabId) ?? baseline ?? EMPTY_PANE_TITLES) : EMPTY_PANE_TITLES,
    () => baseline ?? EMPTY_PANE_TITLES
  )
}

export function useLivePaneTitlesValue<T extends string | null | undefined>(
  tabId: string | null,
  selector: (
    layout: AppState['terminalLayoutsByTabId'][string] | undefined,
    titles: Record<number, string> | undefined
  ) => T
): T | undefined {
  const view = useAppStateView()
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) => {
      if (tabId === null) {
        return subscribeToNothing()
      }
      const stopLayout = subscribeAppStoreEntry('terminalLayoutsByTabId', tabId, listener)
      // The live key also notifies on changes to the stored pane titles.
      const stopTitle = store
        ? store.paneTitles.subscribeKey(tabId, listener)
        : subscribeAppStoreEntry('runtimePaneTitlesByTabId', tabId, listener)
      return () => {
        stopLayout()
        stopTitle()
      }
    },
    [store, tabId]
  )
  return useAppViewExternalStore(subscribe, () => {
    if (tabId === null) {
      return undefined
    }
    const state = view.getState()
    return selector(
      state.terminalLayoutsByTabId?.[tabId],
      readLiveRuntimePaneTitles(state.runtimePaneTitlesByTabId, tabId)
    )
  })
}

export function useLiveTerminalTabTitle(
  tabId: string | null | undefined,
  baselineTitle: string
): string {
  const store = getAppLiveTabTitleStore()
  const subscribe = useCallback(
    (listener: () => void) =>
      store && tabId ? store.terminalTitles.subscribeKey(tabId, listener) : subscribeToNothing(),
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
      store && tabId ? store.tabLabels.subscribeKey(tabId, listener) : subscribeToNothing(),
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
      enabled && store ? store.subscribeAny(() => listener()) : subscribeToNothing(),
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
    () =>
      recomputeOn([version], () =>
        enabled ? readLiveRuntimePaneTitlesRecord(baseline) : baseline
      ),
    [baseline, enabled, version]
  )
}
