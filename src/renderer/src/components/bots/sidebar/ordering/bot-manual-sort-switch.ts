import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { switchListSortToManualAfterDrop } from '@/components/sidebar/worktree-list/listing/manual-sort-switch-toast'
import {
  botSidebarSortKey,
  type BotSidebarSortBy
} from '../../../../../../shared/bots/sidebar/bot-sidebar-view'

const BOT_MANUAL_SORT_SWITCH_TOAST_ID = 'bots-manual-sort-switch'

// Take a translate fn so React Compiler caches render-time labels on the caller's `t`.
export const BOT_SORT_LABELS: Record<BotSidebarSortBy, (t: Translate) => string> = {
  manual: (t) => t('bots.options.sortManual', 'Manual'),
  smart: (t) => t('bots.options.sortSmart', 'Agent Activity'),
  recent: (t) => t('bots.options.sortRecent', 'Recent'),
  name: (t) => t('bots.options.sortName', 'Name')
}

export type BotSortSwitchGuard = {
  shouldSwitch: () => boolean
  release: () => void
}

// Cancel the post-drop switch to Manual if the user changes the sort choice while the drop is saving.
export function captureBotSortSwitchGuard(): BotSortSwitchGuard {
  const startedSortKey = botSidebarSortKey(useAppStore.getState().botSidebarView)
  let changed = false
  const unsubscribe = subscribeAppStoreKeys(['botSidebarView'], () => {
    if (botSidebarSortKey(useAppStore.getState().botSidebarView) !== startedSortKey) {
      changed = true
      unsubscribe()
    }
  })
  return {
    shouldSwitch: () =>
      !changed && botSidebarSortKey(useAppStore.getState().botSidebarView) === startedSortKey,
    release: unsubscribe
  }
}

export function switchBotSortToManualAfterDrop(options?: {
  onRestore?: () => void | boolean | Promise<boolean>
}): void {
  switchListSortToManualAfterDrop({
    toastId: BOT_MANUAL_SORT_SWITCH_TOAST_ID,
    selectSortBy: (state) => state.botSidebarView.sortBy,
    setSortBy: (sortBy) => appStoreActions.setBotSidebarView({ sortBy }),
    labelOf: (sortBy) => BOT_SORT_LABELS[sortBy]?.(translate),
    description: translate(
      'bots.options.manualSortSwitchDescription',
      'Manual keeps bots where you drop them.'
    ),
    onRestore: options?.onRestore
  })
}
