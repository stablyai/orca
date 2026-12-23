import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'

export type RightSidebarSplitSlot = 'top' | 'bottom'

export type RightSidebarSplitTabs = {
  primaryTab: ActiveRightSidebarTab
  secondaryTab: ActiveRightSidebarTab | null
}

type TabIdItem = { readonly id: ActiveRightSidebarTab }

const PREFERRED_DEFAULT_SECONDARY_TABS: readonly ActiveRightSidebarTab[] = [
  'explorer',
  'source-control',
  'vault',
  'checks'
]

/** Returns the rendered secondary tab, or null when unsplit, hidden on this workspace, or duplicating the top slot. */
export function resolveRightSidebarSecondaryEffectiveTab({
  secondaryTab,
  primaryEffectiveTab,
  visibleItems
}: {
  secondaryTab: ActiveRightSidebarTab | null
  primaryEffectiveTab: ActiveRightSidebarTab
  visibleItems: readonly TabIdItem[]
}): ActiveRightSidebarTab | null {
  if (!secondaryTab || visibleItems.length < 2) {
    return null
  }
  if (secondaryTab === primaryEffectiveTab) {
    return null
  }
  return visibleItems.some((item) => item.id === secondaryTab) ? secondaryTab : null
}

/** Picks a sensible partner panel when splitting without an explicit target tab. */
export function pickDefaultSecondaryTab(
  primaryTab: ActiveRightSidebarTab,
  visibleItems: readonly TabIdItem[]
): ActiveRightSidebarTab | null {
  for (const preferred of PREFERRED_DEFAULT_SECONDARY_TABS) {
    if (preferred !== primaryTab && visibleItems.some((item) => item.id === preferred)) {
      return preferred
    }
  }
  const fallback = visibleItems.find((item) => item.id !== primaryTab)
  return fallback ? fallback.id : null
}

/** Selecting a tab in the top bar swaps slots if that tab is already open in the lower split. */
export function resolvePrimaryTabSelection(
  primaryTab: ActiveRightSidebarTab,
  secondaryTab: ActiveRightSidebarTab | null,
  targetTab: ActiveRightSidebarTab
): RightSidebarSplitTabs {
  if (secondaryTab !== null && targetTab === secondaryTab) {
    return { primaryTab: targetTab, secondaryTab: primaryTab }
  }
  return { primaryTab: targetTab, secondaryTab }
}

/** Selecting a tab in the lower strip swaps slots if that tab is currently in the upper split. */
export function resolveSecondaryTabSelection(
  primaryTab: ActiveRightSidebarTab,
  secondaryTab: ActiveRightSidebarTab | null,
  targetTab: ActiveRightSidebarTab
): RightSidebarSplitTabs {
  if (targetTab === primaryTab) {
    return secondaryTab !== null
      ? { primaryTab: secondaryTab, secondaryTab: targetTab }
      : { primaryTab, secondaryTab: null }
  }
  return { primaryTab, secondaryTab: targetTab }
}

/** Resolves dropping an activity-bar tab onto the upper or lower split drop zone; null means no-op. */
export function resolveRightSidebarSplitDrop({
  primaryTab,
  secondaryTab,
  draggedTab,
  targetSlot
}: {
  primaryTab: ActiveRightSidebarTab
  secondaryTab: ActiveRightSidebarTab | null
  draggedTab: ActiveRightSidebarTab
  targetSlot: RightSidebarSplitSlot
}): RightSidebarSplitTabs | null {
  if (targetSlot === 'bottom') {
    if (secondaryTab === null) {
      if (draggedTab === primaryTab) {
        return null
      }
      return { primaryTab, secondaryTab: draggedTab }
    }
    if (draggedTab === secondaryTab) {
      return null
    }
    if (draggedTab === primaryTab) {
      return { primaryTab: secondaryTab, secondaryTab: primaryTab }
    }
    return { primaryTab, secondaryTab: draggedTab }
  }

  if (draggedTab === primaryTab) {
    return null
  }
  if (secondaryTab !== null && draggedTab === secondaryTab) {
    return { primaryTab: secondaryTab, secondaryTab: primaryTab }
  }
  return { primaryTab: draggedTab, secondaryTab }
}

/** Closing the lower slot keeps the upper tab; closing the upper slot promotes the lower tab. */
export function resolveCloseRightSidebarSplit(
  primaryTab: ActiveRightSidebarTab,
  secondaryTab: ActiveRightSidebarTab | null,
  closingSlot: RightSidebarSplitSlot = 'bottom'
): RightSidebarSplitTabs {
  if (secondaryTab === null) {
    return { primaryTab, secondaryTab: null }
  }
  if (closingSlot === 'top') {
    return { primaryTab: secondaryTab, secondaryTab: null }
  }
  return { primaryTab, secondaryTab: null }
}
