// Reverse index for desktop-only browser tabs and lazy per-workspace group lookup on RemoteServerLayoutCache.

import { ReverseIndexedMap } from '../../../shared/collections/reverse-indexed-map'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'

const NO_DESKTOP_ONLY_TABS: readonly string[] = []

function desktopOnlyBrowserTabIds(layout: PublishedWorkspaceLayout): readonly string[] {
  let ids: string[] | undefined
  for (const tab of layout.browserTabs) {
    if (tab.clientHost?.desktopOnly) {
      ;(ids ??= []).push(tab.id)
    }
  }
  return ids ?? NO_DESKTOP_ONLY_TABS
}

function indexDesktopOnlyBrowserTabGroups(layout: PublishedWorkspaceLayout): Map<string, string> {
  const byBrowserTabId = new Map<string, string>()
  let desktopTabIds: Set<string> | undefined
  for (const tab of layout.browserTabs) {
    if (tab.clientHost?.desktopOnly) {
      ;(desktopTabIds ??= new Set()).add(tab.id)
    }
  }
  if (!desktopTabIds) {
    return byBrowserTabId
  }
  const entityByTabId = new Map<string, string>()
  const matchedEntities = new Set<string>()
  for (const tab of layout.tabs) {
    if (
      tab.id &&
      tab.kind === 'browser' &&
      desktopTabIds.has(tab.entityId) &&
      !matchedEntities.has(tab.entityId)
    ) {
      matchedEntities.add(tab.entityId)
      entityByTabId.set(tab.id, tab.entityId)
    }
  }
  if (entityByTabId.size === 0) {
    return byBrowserTabId
  }
  for (const group of layout.groups) {
    for (const tabId of group.tabIds) {
      const entityId = entityByTabId.get(tabId)
      if (entityId !== undefined && !byBrowserTabId.has(entityId)) {
        byBrowserTabId.set(entityId, group.id)
      }
    }
  }
  return byBrowserTabId
}

export function createDesktopOnlyLayoutMap(): ReverseIndexedMap<
  string,
  PublishedWorkspaceLayout,
  string
> {
  return new ReverseIndexedMap(
    desktopOnlyBrowserTabIds,
    (previous, next) => previous === next || previous.browserTabs === next.browserTabs
  )
}

export class DesktopOnlyBrowserTabGroupCache {
  private readonly byWorkspace = new Map<
    string,
    { readonly layout: PublishedWorkspaceLayout; readonly byBrowserTabId: Map<string, string> }
  >()

  groupIdFor(
    key: string,
    layout: PublishedWorkspaceLayout | undefined,
    browserTabId: string
  ): string | undefined {
    if (!layout) {
      this.byWorkspace.delete(key)
      return undefined
    }
    const cached = this.byWorkspace.get(key)
    if (cached && cached.layout === layout) {
      return cached.byBrowserTabId.get(browserTabId)
    }
    const byBrowserTabId = indexDesktopOnlyBrowserTabGroups(layout)
    this.byWorkspace.set(key, { layout, byBrowserTabId })
    return byBrowserTabId.get(browserTabId)
  }

  delete(key: string): void {
    this.byWorkspace.delete(key)
  }

  clear(): void {
    this.byWorkspace.clear()
  }
}
