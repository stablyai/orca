import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { SORT_OPTIONS } from '../controls/sidebar-workspace-option-items'

const MANUAL_SORT_SWITCH_TOAST_ID = 'sidebar-manual-sort-switch'

type ManualSortSwitchToastConfig<SortBy extends string> = {
  toastId: string
  selectSortBy: (state: ReturnType<typeof useAppStore.getState>) => SortBy | 'manual'
  setSortBy: (sortBy: SortBy | 'manual') => void
  labelOf: (sortBy: SortBy) => string | undefined
  description: string
  onRestore?: () => void | boolean | Promise<boolean>
}

export function switchListSortToManualAfterDrop<SortBy extends string>(
  config: ManualSortSwitchToastConfig<SortBy>
): void {
  const state = useAppStore.getState()
  if (!state.switchToManualSortOnDrag) {
    return
  }
  const previousSortBy = config.selectSortBy(state)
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
  let restoring = false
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
            onClick: (event) => {
              if (restoring) {
                event?.preventDefault?.()
                return
              }
              if (retired) {
                return
              }
              const result = config.onRestore?.()
              if (result instanceof Promise) {
                event?.preventDefault?.()
                restoring = true
                void result.then(
                  (ok) => {
                    restoring = false
                    if (!retired && ok !== false) {
                      config.setSortBy(previousSortBy)
                    }
                  },
                  () => {
                    restoring = false
                  }
                )
                return
              }
              if (result !== false) {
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
