import { useCallback, useEffect, useMemo } from 'react'
import type React from 'react'
import {
  useListMultiSelection,
  type ListMultiSelection
} from '@/lib/list-interaction/use-list-multi-selection'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationListViewItem } from './automation-list-view'

export type AutomationListSelection = ListMultiSelection<AutomationListRow>

const getRowKey = (row: AutomationListRow): string => row.key

/** Cmd/Ctrl- and Shift-click over the rows as drawn; other apps' automations stay out. */
export function useAutomationListSelection(
  orderedItems: readonly AutomationListViewItem[],
  listRef: React.RefObject<HTMLElement | null>
): AutomationListSelection {
  const rows = useMemo(
    () => orderedItems.flatMap((item) => (item.kind === 'local' ? [item.row] : [])),
    [orderedItems]
  )
  const getScope = useCallback(() => listRef.current, [listRef])
  const selection = useListMultiSelection({ items: rows, getKey: getRowKey, getScope })
  const { clearSelection } = selection
  const hasSelection = selection.selectedKeys.size > 0
  useEffect(() => {
    if (!hasSelection) {
      return
    }
    // Escape leaves the page otherwise.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !isImeOwnedKeyboardEvent(event) &&
        !hasVisibleOverlay()
      ) {
        event.preventDefault()
        clearSelection()
      }
    }
    addAppKeyListener('keydown', onKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [hasSelection, clearSelection])
  return selection
}
