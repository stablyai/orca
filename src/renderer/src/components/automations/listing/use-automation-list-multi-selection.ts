import { useCallback, useEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { AutomationRowAction } from '../hosts/automation-captured-owner'
import { summarizeBulkAutomationSelection } from './automation-bulk-selection'
import type { AutomationListRow } from './automation-list-row-identity'
import type { AutomationListViewItem } from './automation-list-view'

const getLocalRowKey = (row: AutomationListRow): string => row.key

export function useAutomationListMultiSelection({
  orderedItems,
  scopeRef,
  isActionEnabled,
  isBulkActionPending,
  setAutomationsEnabled,
  requestBulkDeleteAutomations
}: {
  orderedItems: readonly AutomationListViewItem[]
  scopeRef: React.RefObject<HTMLElement | null>
  isActionEnabled: (row: AutomationListRow, action: AutomationRowAction) => boolean
  isBulkActionPending: boolean
  setAutomationsEnabled?: (
    rows: readonly AutomationListRow[],
    enabled: boolean
  ) => Promise<boolean> | void
  requestBulkDeleteAutomations?: (rows: readonly AutomationListRow[]) => void
}) {
  const localRows = useMemo(
    () => orderedItems.flatMap((item) => (item.kind === 'local' ? [item.row] : [])),
    [orderedItems]
  )
  const getScope = useCallback(() => scopeRef.current, [scopeRef])
  const {
    selectedKeys,
    selectedItems,
    clearSelection,
    updateSelectionForGesture,
    selectForContextMenu
  } = useListMultiSelection({
    items: localRows,
    getKey: getLocalRowKey,
    getScope
  })
  const summary = useMemo(
    () => summarizeBulkAutomationSelection(selectedItems, isActionEnabled),
    [selectedItems, isActionEnabled]
  )

  useEffect(() => {
    if (selectedKeys.size === 0) {
      return
    }
    const clearOnEscape = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event) ||
        hasVisibleOverlay()
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      clearSelection()
    }
    addAppKeyListener('keydown', clearOnEscape, { first: true })
    return () => removeAppKeyListener('keydown', clearOnEscape)
  }, [selectedKeys.size, clearSelection])

  const selectedKeysRef = useRef(selectedKeys)
  useEffect(() => {
    selectedKeysRef.current = selectedKeys
  }, [selectedKeys])

  const onSelectionGesture = useCallback(
    (
      row: AutomationListRow,
      event: Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>
    ): boolean => updateSelectionForGesture(event, row),
    [updateSelectionForGesture]
  )
  const onClearMultiSelection = useCallback(
    (row: AutomationListRow): void => clearSelection(row),
    [clearSelection]
  )
  const onContextMenuSelect = useCallback(
    (row: AutomationListRow): readonly AutomationListRow[] => {
      const current = selectedKeysRef.current
      if (current.has(row.key) && current.size > 1) {
        return selectForContextMenu(row)
      }
      if (current.size > 0) {
        clearSelection(row)
      }
      return [row]
    },
    [clearSelection, selectForContextMenu]
  )
  const onBulkSetEnabled = useCallback(
    (rows: readonly AutomationListRow[], enabled: boolean): void => {
      const startingSelection = selectedKeysRef.current
      void Promise.resolve(setAutomationsEnabled?.(rows, enabled)).then((updated) => {
        if (updated === true && selectedKeysRef.current === startingSelection) {
          clearSelection()
        }
      })
    },
    [clearSelection, setAutomationsEnabled]
  )
  const onBulkDelete = useCallback(
    (rows: readonly AutomationListRow[]): void => {
      requestBulkDeleteAutomations?.(rows)
    },
    [requestBulkDeleteAutomations]
  )

  const multiSelectHandlers = useMemo(
    () => ({
      isBulkActionPending,
      onSelectionGesture,
      onClearMultiSelection,
      onContextMenuSelect,
      onBulkSetEnabled,
      onBulkDelete
    }),
    [
      isBulkActionPending,
      onBulkDelete,
      onBulkSetEnabled,
      onClearMultiSelection,
      onContextMenuSelect,
      onSelectionGesture
    ]
  )
  const selectedRowMultiSelect = useMemo(
    () => ({ ...multiSelectHandlers, isMultiSelected: true }),
    [multiSelectHandlers]
  )
  const unselectedRowMultiSelect = useMemo(
    () => ({ ...multiSelectHandlers, isMultiSelected: false }),
    [multiSelectHandlers]
  )

  return {
    selectedKeys,
    selectedItems,
    summary,
    clearSelection,
    selectedRowMultiSelect,
    unselectedRowMultiSelect,
    onBulkSetEnabled,
    onBulkDelete
  }
}
