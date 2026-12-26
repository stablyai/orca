import { useCallback } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BrowserAddressBarSuggestion } from '../assemble-chrome/address-bar/browser-address-bar-suggestions'
import { appStoreActions } from '@/store/actions'

type RemovableRow = Pick<BrowserAddressBarSuggestion, 'normalizedUrl' | 'docLocation'>

export function isRemovableHistoryRow(row: RemovableRow): boolean {
  return row.docLocation !== undefined || row.normalizedUrl !== undefined
}

/** Removes a visited page or document from history, so it stops being suggested anywhere. */
export function useRemoveHistoryRow(): (row: RemovableRow) => void {
  const removeBrowserHistoryEntry = appStoreActions.removeBrowserHistoryEntry
  const removeWorkspaceDocHistoryEntry = appStoreActions.removeWorkspaceDocHistoryEntry
  return useCallback(
    (row: RemovableRow) => {
      if (row.docLocation) {
        removeWorkspaceDocHistoryEntry(row.docLocation)
      } else if (row.normalizedUrl !== undefined) {
        removeBrowserHistoryEntry(row.normalizedUrl)
      }
    },
    [removeBrowserHistoryEntry, removeWorkspaceDocHistoryEntry]
  )
}

/** Chrome's Shift+Delete (Shift+Fn+Delete on Mac laptops) on the highlighted row. */
export function isRemoveRowShortcut(event: React.KeyboardEvent): boolean {
  return (
    event.key === 'Delete' &&
    event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !isImeOwnedKeyboardEvent(event)
  )
}
