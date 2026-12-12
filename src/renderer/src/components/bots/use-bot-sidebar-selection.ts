import { useCallback, useEffect, useMemo, type MouseEvent } from 'react'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import type {
  BotSidebarEntryRow,
  BotSidebarTreeRow
} from '../../../../shared/bots/bot-sidebar-folder-rows'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'

type SidebarEntry = ReturnType<typeof getHostKeyedBotSidebarEntries>[number]

function getRowKey({ id }: BotSidebarEntryRow<SidebarEntry>): string {
  return id
}

export function useBotSidebarSelection(
  treeRows: readonly BotSidebarTreeRow<SidebarEntry>[],
  getListScope: () => HTMLElement | null,
  searchOpen: boolean
) {
  const selectableRows = useMemo(
    () =>
      treeRows.filter(
        (row): row is BotSidebarEntryRow<SidebarEntry> =>
          row.kind === 'entry' && row.entry.kind === 'bot'
      ),
    [treeRows]
  )
  const { selectedKeys, clearSelection, selectForContextMenu, updateSelectionForGesture } =
    useListMultiSelection({ items: selectableRows, getKey: getRowKey, getScope: getListScope })
  const selectedEntryKeys = useMemo(() => [...selectedKeys], [selectedKeys])
  useEffect(() => {
    if (searchOpen) {
      clearSelection()
    }
  }, [searchOpen, clearSelection])
  const handleSelectionGesture = useCallback(
    (event: MouseEvent<HTMLElement>, entryKey: string) => {
      const row = selectableRows.find((candidate) => candidate.id === entryKey)
      if (!row) {
        return
      }
      if (updateSelectionForGesture(event, row)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (selectedKeys.size > 0) {
        clearSelection(row)
      }
    },
    [selectableRows, updateSelectionForGesture, clearSelection, selectedKeys.size]
  )
  const handleSelectionContextMenu = useCallback(
    (entryKey: string) => {
      const row = selectableRows.find((candidate) => candidate.id === entryKey)
      if (row) {
        selectForContextMenu(row)
      }
    },
    [selectableRows, selectForContextMenu]
  )
  return {
    selectedEntryKeys,
    multiselectable: selectableRows.length > 1,
    handleSelectionGesture,
    handleSelectionContextMenu
  }
}
