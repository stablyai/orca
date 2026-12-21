import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { switchListSortToManualAfterDrop } from '@/components/sidebar/worktree-list/listing/manual-sort-switch-toast'
import type { BotSidebarSortBy } from '../../../../shared/bots/bot-sidebar-view'

const BOT_MANUAL_SORT_SWITCH_TOAST_ID = 'bots-manual-sort-switch'

// Take a translate fn so React Compiler caches render-time labels on the caller's `t`.
export const BOT_SORT_LABELS: Record<BotSidebarSortBy, (t: Translate) => string> = {
  manual: (t) => t('bots.options.sortManual', 'Manual'),
  smart: (t) => t('bots.options.sortSmart', 'Agent Activity'),
  recent: (t) => t('bots.options.sortRecent', 'Recent'),
  name: (t) => t('bots.options.sortName', 'Name')
}

export function switchBotSortToManualAfterDrop(options?: { onRestore?: () => void }): void {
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
