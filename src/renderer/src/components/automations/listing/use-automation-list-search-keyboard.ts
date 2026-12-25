import React, { useRef } from 'react'
import type { AutomationPaneTab } from '../automation-page-state'
import {
  createAutomationListEnterHandler,
  getAutomationListArrowNavigationTarget,
  type AutomationListArrowKey
} from './automation-list-keyboard-navigation'
import type { AutomationListViewItem } from './automation-list-view'

export function useAutomationListSearchKeyboard({
  listRef,
  orderedItems,
  selectedRowKey,
  selectedExternalKey,
  selectAutomationRow,
  selectExternalKey,
  setActivePaneTab,
  onOpenDetail
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  orderedItems: readonly AutomationListViewItem[]
  selectedRowKey: string | null
  selectedExternalKey: string | null
  selectAutomationRow: (rowKey: string | null) => void
  selectExternalKey: (externalKey: string | null) => void
  setActivePaneTab: (tab: AutomationPaneTab) => void
  onOpenDetail: () => void
}) {
  const pendingKeyboardScrollRef = useRef(false)
  const visibleItems = React.useMemo(
    () => orderedItems.map((item) => ({ kind: item.kind, id: item.id })),
    [orderedItems]
  )
  const handleSearchArrowNavigate = React.useCallback(
    (key: AutomationListArrowKey) => {
      const next = getAutomationListArrowNavigationTarget({
        items: visibleItems,
        selectedId: selectedRowKey,
        selectedExternalKey,
        key
      })
      if (!next) {
        return
      }
      const alreadySelected =
        next.kind === 'local'
          ? selectedExternalKey === null && selectedRowKey === next.id
          : selectedExternalKey === next.id
      if (alreadySelected) {
        listRef.current
          ?.querySelector('[data-current="true"]')
          ?.scrollIntoView({ block: 'nearest' })
        return
      }
      pendingKeyboardScrollRef.current = true
      if (next.kind === 'local') {
        selectExternalKey(null)
        selectAutomationRow(next.id)
      } else {
        selectAutomationRow(null)
        selectExternalKey(next.id)
        setActivePaneTab('overview')
      }
    },
    [
      listRef,
      selectAutomationRow,
      selectExternalKey,
      selectedExternalKey,
      selectedRowKey,
      setActivePaneTab,
      visibleItems
    ]
  )
  const handleSearchEnter = createAutomationListEnterHandler({
    items: visibleItems,
    selectedId: selectedRowKey,
    selectedExternalKey,
    selectAutomationRow,
    selectExternalKey,
    setActivePaneTab,
    onOpenDetail
  })
  React.useEffect(() => {
    if (!pendingKeyboardScrollRef.current) {
      return
    }
    pendingKeyboardScrollRef.current = false
    listRef.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [listRef, selectedExternalKey, selectedRowKey])

  return { handleSearchArrowNavigate, handleSearchEnter }
}
