import { toast } from 'sonner'
import { actionToast } from '@/lib/toast/action-toast'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { SORT_OPTIONS } from '../controls/sidebar-workspace-option-items'

const MANUAL_SORT_SWITCH_TOAST_ID = 'sidebar-manual-sort-switch'

// Notify that reordering switches the shared sort setting to Manual.
export function switchSortToManualAfterDrop(): void {
  const { sortBy: previousSortBy, setSortBy } = useAppStore.getState()
  if (previousSortBy === 'manual') {
    return
  }
  setSortBy('manual')

  // Why: any later sort change makes "Back to …" stale, so retire the toast instead of letting it clobber that choice.
  let retired = false
  const retire = (): void => {
    retired = true
    unsubscribe()
  }
  const unsubscribe = useAppStore.subscribe((state, prev) => {
    if (state.sortBy !== prev.sortBy) {
      retire()
      toast.dismiss(MANUAL_SORT_SWITCH_TOAST_ID)
    }
  })
  const previousLabel = SORT_OPTIONS.find((option) => option.id === previousSortBy)?.label
  actionToast.info(
    translate('auto.components.sidebar.manualSortSwitch.title', 'Sort changed to Manual'),
    {
      id: MANUAL_SORT_SWITCH_TOAST_ID,
      description: translate(
        'auto.components.sidebar.manualSortSwitch.description',
        'Manual keeps workspaces where you drop them.'
      ),
      timing: { offerExpiresAfterMs: 8000 },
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
                setSortBy(previousSortBy)
              }
            }
          }
        : undefined
    }
  )
}
