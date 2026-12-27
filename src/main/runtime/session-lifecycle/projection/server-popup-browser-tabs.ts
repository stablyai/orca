import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  hasEngineBrowserRowsToReconcile,
  hasRuntimeBrowserEngineSessionTab
} from '../../browser/installation/runtime-browser-commands-factory'

type RuntimeMobileSessionSnapshotTab = RuntimeMobileSessionTabsSnapshot['tabs'][number]

export type ServerPopupBridgeLike = {
  tabList?: (worktreeId?: string) => { tabs: BrowserTabInfo[] }
  isListedServerPopupPage?: (browserPageId: string) => boolean
  hasListedServerPopupPages?: (worktreeId?: string) => boolean
}

export function isServerPopupSessionTab(tab: RuntimeMobileSessionSnapshotTab): boolean {
  return (
    tab.type === 'browser' &&
    typeof tab.browserPageId === 'string' &&
    browserPopupPageWebContentsId(tab.browserPageId) !== null
  )
}

export function hasServerPopupSessionTabs(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  worktreeId: string,
  bridge: ServerPopupBridgeLike | null | undefined
): boolean {
  return (
    bridge?.hasListedServerPopupPages?.(worktreeId) === true ||
    snapshot?.tabs.some(isServerPopupSessionTab) === true
  )
}

export function selectServerBrowserTabs(
  worktreeId: string,
  backend: { ownsTab: (pageId: string) => boolean } | null | undefined,
  bridge: ServerPopupBridgeLike | null | undefined,
  listUnstarted: (worktreeId: string) => BrowserTabInfo[],
  rendererPageIds: ReadonlySet<string>
): BrowserTabInfo[] {
  if (!bridge?.tabList) {
    return []
  }
  const liveTabs =
    backend || bridge.hasListedServerPopupPages?.(worktreeId)
      ? bridge
          .tabList(worktreeId)
          .tabs.filter((tab) =>
            Boolean(
              backend?.ownsTab(tab.openerBrowserPageId ?? tab.browserPageId) ||
              (tab.openerBrowserPageId !== undefined &&
                bridge.isListedServerPopupPage?.(tab.browserPageId))
            )
          )
      : []
  const unstarted = backend ? listUnstarted(worktreeId) : []
  return [...liveTabs, ...unstarted].filter((tab) => !rendererPageIds.has(tab.browserPageId))
}

export function resolveHeadlessBrowserActivationHydration(
  clientPageOwnedByWindow: boolean | null,
  hasOffscreenBackend: boolean,
  isServerPopup: boolean,
  hasSnapshot: boolean
): false | undefined | { allowAttachedWindow: true; onlyRuntimeOwnedTerminals: boolean } {
  if (
    clientPageOwnedByWindow === false ||
    (!hasOffscreenBackend && clientPageOwnedByWindow === null && !isServerPopup)
  ) {
    return false
  }
  return isServerPopup
    ? { allowAttachedWindow: true, onlyRuntimeOwnedTerminals: !hasSnapshot }
    : undefined
}

export function shouldPreserveServerBrowserSessionTab(input: {
  worktreeId?: string
  tab: RuntimeMobileSessionSnapshotTab
  hasOffscreenBackend: boolean
  isHeadlessPublicationBase: boolean
  isHeadlessOwnedBrowserTab: boolean
  getListedTabsByPageId: () => ReadonlyMap<string, unknown>
  bridge: ServerPopupBridgeLike | null | undefined
}): boolean {
  if (
    input.tab.type === 'browser' &&
    typeof input.tab.browserPageId === 'string' &&
    input.bridge?.isListedServerPopupPage?.(input.tab.browserPageId) === true
  ) {
    return input.getListedTabsByPageId().has(input.tab.browserPageId)
  }
  if (!input.hasOffscreenBackend) {
    return (
      typeof input.worktreeId === 'string' &&
      input.tab.type === 'browser' &&
      typeof input.tab.browserPageId === 'string' &&
      hasRuntimeBrowserEngineSessionTab(input.worktreeId, input.tab.browserPageId)
    )
  }
  return (
    input.isHeadlessPublicationBase ||
    (input.isHeadlessOwnedBrowserTab &&
      input.tab.type === 'browser' &&
      typeof input.tab.browserPageId === 'string' &&
      input.getListedTabsByPageId().has(input.tab.browserPageId))
  )
}

export function syncRuntimeBrowserTabsForWorktree(input: {
  worktreeId: string
  hasOffscreenBackend: boolean
  hasClientBrowserPages: boolean
  bridge: ServerPopupBridgeLike | null | undefined
  getSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  hydrate: (
    worktreeId: string,
    options?: { allowAttachedWindow?: boolean; onlyRuntimeOwnedTerminals?: boolean }
  ) => ReadonlySet<string>
  reconcile: (worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot) => void
}): void {
  const { worktreeId, hasOffscreenBackend, hasClientBrowserPages } = input
  const existingSnapshot = input.getSnapshot(worktreeId)
  const hasEngineTabs =
    !hasOffscreenBackend && hasEngineBrowserRowsToReconcile(worktreeId, existingSnapshot?.tabs)
  const hasServerPopups =
    !hasOffscreenBackend &&
    !hasEngineTabs &&
    !hasClientBrowserPages &&
    hasServerPopupSessionTabs(existingSnapshot, worktreeId, input.bridge)
  if (!hasOffscreenBackend && !hasEngineTabs && !hasClientBrowserPages && !hasServerPopups) {
    return
  }
  const reconciled =
    hasServerPopups && existingSnapshot
      ? undefined
      : input.hydrate(
          worktreeId,
          (hasClientBrowserPages && !hasEngineTabs) || hasServerPopups
            ? { allowAttachedWindow: true, onlyRuntimeOwnedTerminals: true }
            : undefined
        )
  const existing = reconciled?.has(worktreeId) ? undefined : input.getSnapshot(worktreeId)
  if (existing) {
    input.reconcile(worktreeId, existing)
  }
}
