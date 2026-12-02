import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { ActivityBarItem } from './activity-bar-buttons'

type ResolveRightSidebarEffectiveTabParams = {
  normalizedActiveTab: ActiveRightSidebarTab
  visibleItems: readonly Pick<ActivityBarItem, 'id'>[]
  activeFolderWorkspaceKey: string | null
  rememberedFolderTab: ActiveRightSidebarTab | null | undefined
  /** A bot's page opens on its first tab (Activity) until a tab is picked there. */
  leadWithFirstTab?: boolean
  /** The user's opt-in: this tab survives workspace switches wherever the target shows it. */
  keptTab?: ActiveRightSidebarTab | null
}

/**
 * The tab to keep across a workspace switch: a new route request (a click or a command) wins,
 * otherwise the tab last displayed, which can be a fallback rather than the stored route.
 */
export function pickRightSidebarKeptTab({
  enabled,
  isNewRouteRequest,
  normalizedActiveTab,
  lastDisplayedTab
}: {
  enabled: boolean
  isNewRouteRequest: boolean
  normalizedActiveTab: ActiveRightSidebarTab
  lastDisplayedTab: ActiveRightSidebarTab | null
}): ActiveRightSidebarTab | null {
  if (!enabled) {
    return null
  }
  return isNewRouteRequest ? normalizedActiveTab : (lastDisplayedTab ?? normalizedActiveTab)
}

export function resolveRightSidebarEffectiveTab({
  normalizedActiveTab,
  visibleItems,
  activeFolderWorkspaceKey,
  rememberedFolderTab,
  leadWithFirstTab = false,
  keptTab = null
}: ResolveRightSidebarEffectiveTabParams): ActiveRightSidebarTab {
  if (visibleItems.length === 0) {
    throw new Error('Right sidebar activity items must include at least one visible tab')
  }

  const isVisible = (tab: ActiveRightSidebarTab): boolean =>
    visibleItems.some((item) => item.id === tab)

  // A tab the target workspace lacks falls through to its remembered or default tab.
  if (keptTab && isVisible(keptTab)) {
    return keptTab
  }

  if (activeFolderWorkspaceKey && rememberedFolderTab && isVisible(rememberedFolderTab)) {
    return rememberedFolderTab
  }

  if (leadWithFirstTab) {
    return visibleItems[0].id
  }

  if (isVisible(normalizedActiveTab)) {
    return normalizedActiveTab
  }

  return visibleItems[0].id
}
