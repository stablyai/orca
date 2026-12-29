import { useSyncExternalStore, type MouseEvent } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

/** Tabs this device shows as an icon only, by unified tab id, oldest first. */
const KEY = 'orca.collapsedTabs.v1'
// Closed tabs are never removed one by one, so the list is bounded instead.
const MAX_IDS = 500
const changes = createListenerSet()
let collapsedIds: ReadonlySet<string> = load()

function load(): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

window.addEventListener('storage', ({ key }) => {
  if (key === null || key === KEY) {
    collapsedIds = load()
    changes.notify()
  }
})

export function useIsTabCollapsed(unifiedTabId: string): boolean {
  return useSyncExternalStore(changes.subscribe, () => collapsedIds.has(unifiedTabId))
}

export function useCollapsedTabIds(): ReadonlySet<string> {
  return useSyncExternalStore(changes.subscribe, () => collapsedIds)
}

export function toggleTabCollapsed(unifiedTabId: string): void {
  const next = new Set(collapsedIds)
  if (!next.delete(unifiedTabId)) {
    next.add(unifiedTabId)
  }
  const ids = [...next].slice(-MAX_IDS)
  collapsedIds = new Set(ids)
  try {
    localStorage.setItem(KEY, JSON.stringify(ids))
  } catch {
    // Full or blocked storage: the tab still collapses until the window reloads.
  }
  changes.notify()
}

/** `enabled` is false while a tab must show in full: a rename, or a bot's fixed-width Home. */
export function useTabCollapse(
  unifiedTabId: string,
  enabled = true
): { collapsed: boolean; toggleOnDoubleClick: (event: MouseEvent) => boolean } {
  const collapsed = useIsTabCollapsed(unifiedTabId) && enabled
  return {
    collapsed,
    /** Toggles for a double-click on the icon or anywhere on a collapsed tab; false when it did not. */
    toggleOnDoubleClick: (event) => {
      const onIcon = event.target instanceof Element && event.target.closest('[data-tab-icon]')
      if (!enabled || !(collapsed || onIcon)) {
        return false
      }
      toggleTabCollapsed(unifiedTabId)
      return true
    }
  }
}
