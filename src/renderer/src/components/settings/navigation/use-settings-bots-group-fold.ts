import { useEffect } from 'react'
import { SETTINGS_BOTS_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { SettingsNavGroupFold, SettingsNavGroupModel } from './SettingsNavGroup'

export const SETTINGS_BOTS_GROUP_ID = 'bots'

/** Fold of the Bots group, saved with the other sidebar folds; opens when one of its pages is shown. */
export function useSettingsBotsGroupFold(
  groups: readonly SettingsNavGroupModel[],
  activeSectionId: string,
  revealRequestTick: number
): SettingsNavGroupFold {
  const collapsed = useAppStore((state) => state.collapsedGroups.has(SETTINGS_BOTS_GROUP_KEY))
  const activeInBots = groups.some(
    (group) =>
      group.id === SETTINGS_BOTS_GROUP_ID &&
      group.sections.some((section) => section.id === activeSectionId)
  )
  // Depends on the page and reveal request only, so folding the group by hand stays folded.
  useEffect(() => {
    if (activeInBots && useAppStore.getState().collapsedGroups.has(SETTINGS_BOTS_GROUP_KEY)) {
      appStoreActions.toggleCollapsedGroup(SETTINGS_BOTS_GROUP_KEY)
    }
  }, [activeInBots, activeSectionId, revealRequestTick])
  return {
    collapsed,
    onToggle: () => appStoreActions.toggleCollapsedGroup(SETTINGS_BOTS_GROUP_KEY)
  }
}
