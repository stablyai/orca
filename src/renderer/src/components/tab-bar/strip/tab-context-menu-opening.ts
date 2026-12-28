import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { focusFrontPane } from '@/lib/pane-manager/pane-focus/front-pane-focus'

export function useTabContextMenuOpening(
  worktreeId: string,
  onOpenChange: (open: boolean) => void,
  retirePendingActivation: () => void
): (open: boolean) => void {
  return useCallback(
    (open: boolean) => {
      if (open) {
        retirePendingActivation()
      } else {
        // The press on the tab took the keyboard from the pane, and the menu closes onto the body.
        const { activeWorktreeId } = useAppStore.getState()
        requestAnimationFrame(() => {
          // A workspace opened meanwhile focuses its own pane.
          if (useAppStore.getState().activeWorktreeId === activeWorktreeId) {
            focusFrontPane(worktreeId)
          }
        })
      }
      onOpenChange(open)
    },
    [onOpenChange, retirePendingActivation, worktreeId]
  )
}
