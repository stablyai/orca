import { useCallback, useEffect, useMemo, useState } from 'react'
import type React from 'react'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { AutomationRowAction } from '../hosts/automation-captured-owner'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationListViewItem } from './automation-list-view'

const getRowKey = (row: AutomationListRow): string => row.key

/** Cmd/Ctrl- and Shift-click over the rows as drawn; other apps' automations stay out. */
export function useAutomationListSelection(
  orderedItems: readonly AutomationListViewItem[],
  listRef: React.RefObject<HTMLElement | null>,
  isActionEnabled: (row: AutomationListRow, action: AutomationRowAction) => boolean
) {
  const rows = useMemo(
    () => orderedItems.flatMap((item) => (item.kind === 'local' ? [item.row] : [])),
    [orderedItems]
  )
  const getScope = useCallback(() => listRef.current, [listRef])
  const selection = useListMultiSelection({ items: rows, getKey: getRowKey, getScope })
  const { selectedKeys, clearSelection, updateSelectionForGesture, selectForContextMenu } =
    selection
  const [menu, setMenu] = useState<{ openedOn: string; keys: ReadonlySet<string> } | null>(null)
  const openMenu = useCallback(
    (row: AutomationListRow) => {
      const picked = selectForContextMenu(row)
      setMenu(
        picked.length > 1 ? { openedOn: row.key, keys: new Set(picked.map(getRowKey)) } : null
      )
    },
    [selectForContextMenu]
  )
  // A long press opens the menu without a right click, so both opening and closing are handled here.
  const onMenuOpenChange = useCallback(
    (row: AutomationListRow, open: boolean) =>
      open ? openMenu(row) : setMenu((current) => (current?.openedOn === row.key ? null : current)),
    [openMenu]
  )
  // Clicking an open menu clears the selection, so the menu keeps its own keys and reads the rows as listed now.
  const menuRows = useMemo(() => rows.filter((row) => menu?.keys.has(row.key)), [rows, menu])
  const stillOffered = useLatestHandler(
    (asked: readonly AutomationListRow[], action: AutomationRowAction) =>
      asked.filter((row) => {
        const listed = rows.find((candidate) => candidate.key === row.key)
        return listed?.automation.name === row.automation.name && isActionEnabled(listed, action)
      })
  )
  // A right click leaves its one row selected; Escape must still leave the page then.
  const hasSelection = selectedKeys.size > 1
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
  return {
    selectedKeys,
    clearSelection,
    updateSelectionForGesture,
    openMenu,
    onMenuOpenChange,
    menuRowsFor: (row: AutomationListRow) => (menu?.openedOn === row.key ? menuRows : null),
    stillOffered
  }
}
