import { normalizeMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMobileSessionClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { dropRetirementProofsForLiveSurfaces } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import { orderMobileSessionTabsByGroups } from './mobile-session-tab-merge'
import { createRuntimeMobileTerminalSurfaceTitles } from './runtime-mobile-terminal-surface-title'
import type {
  RuntimeMobileSessionProjectionHost,
  RuntimeMobileSessionProjectionInput
} from './runtime-mobile-session-projection-contract'

/** Surfaces live desktop browser popups (e.g. OAuth/SSO) as streamable tabs for paired mobile clients. */
export function appendLiveBrowserPopupTabs(
  tabs: RuntimeMobileSessionClientTab[],
  liveBrowserTabsByPageId: ReadonlyMap<string, BrowserTabInfo>
): void {
  const projectedIds = new Set(
    tabs.flatMap((tab) => (tab.type === 'browser' && tab.browserPageId ? [tab.browserPageId] : []))
  )
  for (const liveTab of liveBrowserTabsByPageId.values()) {
    if (!liveTab.openerBrowserPageId || projectedIds.has(liveTab.browserPageId)) {
      continue
    }
    tabs.push({
      type: 'browser',
      id: liveTab.browserPageId,
      title: liveTab.title || liveTab.url || 'Browser',
      browserWorkspaceId: liveTab.browserPageId,
      browserPageId: liveTab.browserPageId,
      browserProfileId: liveTab.profileId ?? undefined,
      url: liveTab.url || 'about:blank',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: false
    })
  }
}

export function finalizeRuntimeMobileSessionTabsResult(
  { snapshot, tabs }: RuntimeMobileSessionProjectionInput,
  host: Pick<
    RuntimeMobileSessionProjectionHost,
    'sanitizeGroups' | 'pruneGroupLayout' | 'collectTabIds' | 'tabs'
  >
): RuntimeMobileSessionTabsResult {
  const disambiguatedTabs = createRuntimeMobileTerminalSurfaceTitles(snapshot.tabs).disambiguate(
    snapshot.worktree,
    tabs,
    host.tabs
  )
  const normalized = normalizeMobileSessionTabSelection({ ...snapshot, tabs: disambiguatedTabs })
  const active = normalized.tabs.find((tab) => tab.isActive) ?? null
  const normalizedTabs = normalized.tabs
  const tabGroups = host.sanitizeGroups(snapshot.tabGroups, normalizedTabs)
  const validGroupIds = new Set(tabGroups?.map((group) => group.id) ?? [])
  const tabGroupLayout =
    snapshot.tabGroupLayout === undefined
      ? undefined
      : host.pruneGroupLayout(snapshot.tabGroupLayout, validGroupIds)
  const activeGroupId =
    snapshot.activeGroupId && validGroupIds.has(snapshot.activeGroupId)
      ? snapshot.activeGroupId
      : (tabGroups?.find((group) =>
          active ? group.tabOrder.some((tabId) => host.collectTabIds([active]).has(tabId)) : false
        )?.id ??
        tabGroups?.[0]?.id ??
        null)
  return {
    worktree: snapshot.worktree,
    publicationEpoch: snapshot.publicationEpoch,
    snapshotVersion: snapshot.snapshotVersion,
    activeGroupId,
    activeTabId: active?.id ?? null,
    activeTabType: active?.type ?? null,
    ...(tabGroups ? { tabGroups } : {}),
    ...(snapshot.tabGroupLayout !== undefined ? { tabGroupLayout } : {}),
    ...(snapshot.retiredTerminalSurfaces
      ? {
          retiredTerminalSurfaces: dropRetirementProofsForLiveSurfaces(
            snapshot.retiredTerminalSurfaces,
            snapshot.tabs
          )
        }
      : {}),
    // Follow group order: merged runtime-kept chat tabs otherwise append to clients' visible strip.
    tabs: tabGroups
      ? orderMobileSessionTabsByGroups(normalizedTabs, tabGroups, tabGroupLayout)
      : normalizedTabs
  }
}
