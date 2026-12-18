import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry as BotSidebarListEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type BotSidebarSelectionEntry = BotSidebarListEntry<Bot, BotGroup, FolderWorkspace>

export type BotSidebarRowSelection = {
  readonly isMultiSelected: boolean
  readonly isBatchSelection: boolean
  readonly onSelectionGesture: (
    event: Pick<React.MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>
  ) => boolean
  readonly onContextMenuSelect: () => readonly BotSidebarSelectionEntry[]
  readonly onClearSelection: () => void
}

const getBotEntryKey = (entry: BotSidebarSelectionEntry): string => entry.id

/** Multi-selection state for the Bots sidebar, scoped independently from Projects. */
export function useBotSidebarSelection({
  entries,
  activeWorkspaceId,
  activeGroupId,
  getListScope,
  searchOpen
}: {
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly activeWorkspaceId: string | null
  readonly activeGroupId: string | null
  readonly getListScope: () => HTMLElement | null
  readonly searchOpen: boolean
}) {
  const activeEntryId = useMemo(
    () =>
      entries.find((entry) =>
        entry.kind === 'group'
          ? activeGroupId === entry.id
          : activeWorkspaceId === folderWorkspaceKey(entry.home.id)
      )?.id ?? null,
    [entries, activeGroupId, activeWorkspaceId]
  )

  const selection = useListMultiSelection({
    items: entries,
    getKey: getBotEntryKey,
    getScope: getListScope
  })

  const {
    selectedKeys,
    selectedItems: selectedEntries,
    clearSelection,
    updateSelectionForGesture,
    selectForContextMenu
  } = selection

  const previousActiveRef = useRef<string | null>(activeEntryId)
  useLayoutEffect(() => {
    const previous = previousActiveRef.current
    previousActiveRef.current = activeEntryId
    if (
      searchOpen ||
      (previous !== activeEntryId &&
        selectedEntries.length === 1 &&
        selectedEntries[0]?.id === previous)
    ) {
      clearSelection()
    }
  }, [activeEntryId, selectedEntries, clearSelection, searchOpen])

  const selectionForEntry = useCallback(
    (entry: BotSidebarSelectionEntry): BotSidebarRowSelection => ({
      isMultiSelected: selectedKeys.has(entry.id),
      isBatchSelection: selectedKeys.size > 1,
      onSelectionGesture: (event) => updateSelectionForGesture(event, entry),
      onContextMenuSelect: () => selectForContextMenu(entry),
      onClearSelection: clearSelection
    }),
    [selectedKeys, updateSelectionForGesture, selectForContextMenu, clearSelection]
  )
  const selectedEntryKeys = useMemo(
    () =>
      selectedEntries.every((entry) => entry.kind === 'bot')
        ? selectedEntries.map(getBotEntryKey)
        : [],
    [selectedEntries]
  )
  return { selectedEntryKeys, selectionForEntry }
}
