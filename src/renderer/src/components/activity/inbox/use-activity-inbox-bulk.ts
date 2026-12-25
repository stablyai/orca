import { useCallback, type RefObject } from 'react'
import type { ActivityInboxBulkAction } from './ActivityInboxBulkActions'

/** The toolbar's bulk action; clearing every row takes the toolbar with it, so focus stays in Activity. */
export function useActivityInboxBulk(
  actions: { bulk: (action: ActivityInboxBulkAction) => void },
  scrollRef: RefObject<HTMLDivElement | null>
): (action: ActivityInboxBulkAction) => void {
  return useCallback(
    (action: ActivityInboxBulkAction) => {
      actions.bulk(action)
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          scrollRef.current?.focus({ preventScroll: true })
        }
      })
    },
    [actions, scrollRef]
  )
}
