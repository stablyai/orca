import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { useAppStore } from '@/store'

type PopoverItem = { key: string; worktreeId: string | null } | null

/** Opens a bot item's popover in the workspace it was opened from; closing one leaves another open one alone. */
export function useActivityInboxPopoverToggle(
  setPopoverItem: Dispatch<SetStateAction<PopoverItem>>
): (key: string, open: boolean) => void {
  return useCallback(
    (key: string, open: boolean) => {
      setPopoverItem((current) =>
        open
          ? { key, worktreeId: useAppStore.getState().activeWorktreeId }
          : current?.key === key
            ? null
            : current
      )
    },
    [setPopoverItem]
  )
}
