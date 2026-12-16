import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { useListMultiSelection } from '@/lib/list-interaction/use-list-multi-selection'
import type { Bot } from '../../../../shared/bot-types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useBotGroupRoomOwner } from '@/lib/use-bot-group-room-owner'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { findBotGroupRoom, type BotGroup } from '../../../../shared/bots/bot-group'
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

const getBotSidebarScope = (): Element | null => document.querySelector('[data-bot-sidebar-list]')

export function useActiveBotGroupKey(groups: readonly BotGroup[]): string | null {
  const activeRoom = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) => {
      const tab = selectFrontTab(state)
      return tab?.contentType === 'room' ? tab : null
    }
  )
  const activeRoomHost = useBotGroupRoomOwner(activeRoom)
  const activeGroup = activeRoom
    ? findBotGroupRoom(groups, activeRoom.entityId, activeRoomHost)?.group
    : null
  return activeGroup ? botSidebarEntryKey(activeGroup) : null
}

/** Multi-selection state for the Bots sidebar, scoped independently from Projects. */
export function useBotSidebarSelection(args: {
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly activeWorkspaceId: string | null
  readonly activeGroupKey: string | null
}): (entry: BotSidebarSelectionEntry) => BotSidebarRowSelection {
  const { entries, activeWorkspaceId, activeGroupKey } = args
  const activeEntryId = useMemo(
    () =>
      entries.find((entry) =>
        entry.kind === 'group'
          ? activeGroupKey === entry.id
          : activeWorkspaceId === folderWorkspaceKey(entry.home.id)
      )?.id ?? null,
    [entries, activeGroupKey, activeWorkspaceId]
  )

  const selection = useListMultiSelection({
    items: entries,
    getKey: getBotEntryKey,
    getScope: getBotSidebarScope
  })

  const {
    selectedKeys,
    selectedItems: selectedEntries,
    setAllSelected,
    clearSelection,
    updateSelectionForGesture,
    selectForContextMenu
  } = selection

  const previousActiveRef = useRef<string | null>(activeEntryId)
  // Drop a stale 1-row selection when navigation activates a different bot/group externally.
  useLayoutEffect(() => {
    const previous = previousActiveRef.current
    if (previous === activeEntryId) {
      return
    }
    previousActiveRef.current = activeEntryId
    if (selectedEntries.length === 1 && selectedEntries[0]?.id === previous) {
      setAllSelected(false)
    }
  }, [activeEntryId, selectedEntries, setAllSelected])

  const clear = useCallback(() => {
    clearSelection()
  }, [clearSelection])

  return useCallback(
    (entry: BotSidebarSelectionEntry): BotSidebarRowSelection => ({
      isMultiSelected: selectedKeys.has(entry.id),
      isBatchSelection: selectedKeys.size > 1,
      onSelectionGesture: (event) => updateSelectionForGesture(event, entry),
      onContextMenuSelect: () => selectForContextMenu(entry),
      onClearSelection: clear
    }),
    [selectedKeys, updateSelectionForGesture, selectForContextMenu, clear]
  )
}
