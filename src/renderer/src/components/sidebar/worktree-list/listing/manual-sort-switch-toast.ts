import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { BotSidebarSortBy } from '../../../../../../shared/bots/bot-sidebar-view'
import { SORT_OPTIONS } from '../controls/sidebar-workspace-option-items'

const MANUAL_SORT_SWITCH_TOAST_ID = 'sidebar-manual-sort-switch'
const BOT_MANUAL_SORT_SWITCH_TOAST_ID = 'bots-manual-sort-switch'

const BOT_SORT_LABELS: Record<BotSidebarSortBy, () => string> = {
  manual: () => translate('bots.options.sortManual', 'Manual'),
  smart: () => translate('bots.options.sortSmart', 'Agent Activity'),
  recent: () => translate('bots.options.sortRecent', 'Recent'),
  name: () => translate('bots.options.sortName', 'Name')
}

export type ManualSortSwitchToastConfig<SortBy extends string> = {
  toastId: string
  selectSortBy: (state: ReturnType<typeof useAppStore.getState>) => SortBy | 'manual'
  setSortBy: (sortBy: SortBy | 'manual') => void
  labelOf: (sortBy: SortBy) => string | undefined
  description: string
}

export function switchListSortToManualAfterDrop<SortBy extends string>(
  config: ManualSortSwitchToastConfig<SortBy>
): void {
  const previousSortBy = config.selectSortBy(useAppStore.getState())
  if (previousSortBy === 'manual') {
    return
  }
  config.setSortBy('manual')

  // Why: any later sort change makes "Back to …" stale, so retire the toast instead of letting it clobber that choice.
  let retired = false
  const retire = (): void => {
    retired = true
    unsubscribe()
  }
  const unsubscribe = useAppStore.subscribe((state, prev) => {
    if (config.selectSortBy(state) !== config.selectSortBy(prev)) {
      retire()
      toast.dismiss(config.toastId)
    }
  })
  const previousLabel = config.labelOf(previousSortBy)
  toast.info(
    translate('auto.components.sidebar.manualSortSwitch.title', 'Sort changed to Manual'),
    {
      id: config.toastId,
      description: config.description,
      duration: 8000,
      onDismiss: retire,
      onAutoClose: retire,
      action: previousLabel
        ? {
            label: translate(
              'auto.components.sidebar.manualSortSwitch.restore',
              'Back to {{label}}',
              {
                label: previousLabel
              }
            ),
            onClick: () => {
              if (!retired) {
                config.setSortBy(previousSortBy)
              }
            }
          }
        : undefined
    }
  )
}

// Notify that reordering switches the shared sort setting to Manual.
export function switchSortToManualAfterDrop(): void {
  switchListSortToManualAfterDrop({
    toastId: MANUAL_SORT_SWITCH_TOAST_ID,
    selectSortBy: (state) => state.sortBy,
    setSortBy: (sortBy) => useAppStore.getState().setSortBy(sortBy),
    labelOf: (sortBy) => SORT_OPTIONS.find((option) => option.id === sortBy)?.label,
    description: translate(
      'auto.components.sidebar.manualSortSwitch.description',
      'Manual keeps workspaces where you drop them.'
    )
  })
}

export function switchBotSortToManualAfterDrop(): void {
  switchListSortToManualAfterDrop({
    toastId: BOT_MANUAL_SORT_SWITCH_TOAST_ID,
    selectSortBy: (state) => state.botSidebarView.sortBy,
    setSortBy: (sortBy) => appStoreActions.setBotSidebarView({ sortBy }),
    labelOf: (sortBy) => BOT_SORT_LABELS[sortBy]?.(),
    description: translate(
      'bots.options.manualSortSwitchDescription',
      'Manual keeps bots where you drop them.'
    )
  })
}
