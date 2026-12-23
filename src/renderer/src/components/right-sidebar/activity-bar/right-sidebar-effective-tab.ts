import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { ActivityBarItem } from './activity-bar-buttons'

type ResolveRightSidebarEffectiveTabParams = {
  normalizedActiveTab: ActiveRightSidebarTab
  visibleItems: readonly Pick<ActivityBarItem, 'id'>[]
  fallbackItems?: readonly Pick<ActivityBarItem, 'id'>[]
  activeFolderWorkspaceKey: string | null
  rememberedFolderTab: ActiveRightSidebarTab | null | undefined
  /** A bot's page opens on its first tab (Activity) until a tab is picked there. */
  leadWithFirstTab?: boolean
}

export function resolveRightSidebarEffectiveTab({
  normalizedActiveTab,
  visibleItems,
  fallbackItems = visibleItems,
  activeFolderWorkspaceKey,
  rememberedFolderTab,
  leadWithFirstTab = false
}: ResolveRightSidebarEffectiveTabParams): ActiveRightSidebarTab {
  if (visibleItems.length === 0) {
    throw new Error('Right sidebar activity items must include at least one visible tab')
  }

  const isVisible = (tab: ActiveRightSidebarTab): boolean =>
    visibleItems.some((item) => item.id === tab)

  if (activeFolderWorkspaceKey && rememberedFolderTab && isVisible(rememberedFolderTab)) {
    return rememberedFolderTab
  }

  const firstFallback = (fallbackItems[0] ?? visibleItems[0]).id
  if (leadWithFirstTab) {
    return firstFallback
  }

  if (isVisible(normalizedActiveTab)) {
    return normalizedActiveTab
  }

  return firstFallback
}
