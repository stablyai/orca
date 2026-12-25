import type { LayoutContentFacts } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

/**
 * Hydrate browser tab live state (url, title, activePageId) and persisted pages from desktop-only
 * layout frames when this window does not already hold live browser state for the tab (for example,
 * after a workspace moves from another window). Existing local state wins so navigations never revert.
 */
export function withFrameBrowserHydration(
  facts: LayoutContentFacts,
  layouts: WorkspaceLayoutCache
): LayoutContentFacts {
  let browserTabs: LayoutContentFacts['browserTabs'] | undefined
  let browserPagesByWorkspace: LayoutContentFacts['browserPagesByWorkspace'] | undefined
  for (const [key, layout] of Object.entries(layouts)) {
    if (layout.browserTabStates) {
      const existing = facts.browserTabs[key]
      for (const [tabId, tabState] of Object.entries(layout.browserTabStates)) {
        if (!existing?.[tabId]) {
          browserTabs ??= { ...facts.browserTabs }
          browserTabs[key] = { ...browserTabs[key], [tabId]: tabState }
        }
      }
    }
    if (layout.browserPagesByWorkspace) {
      for (const [tabId, pages] of Object.entries(layout.browserPagesByWorkspace)) {
        if (!facts.browserPagesByWorkspace?.[tabId]?.length && pages.length > 0) {
          browserPagesByWorkspace ??= { ...facts.browserPagesByWorkspace }
          browserPagesByWorkspace[tabId] = pages
        }
      }
    }
  }
  if (!browserTabs && !browserPagesByWorkspace) {
    return facts
  }
  return {
    ...facts,
    ...(browserTabs ? { browserTabs } : {}),
    ...(browserPagesByWorkspace ? { browserPagesByWorkspace } : {})
  }
}
