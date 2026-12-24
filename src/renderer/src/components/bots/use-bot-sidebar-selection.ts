import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import {
  type ListMultiSelection,
  useListMultiSelection
} from '@/lib/list-interaction/use-list-multi-selection'
import { shallow } from '@/store/shallow'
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

const getBotSidebarScope = (): Element | null => document.querySelector('[data-bot-sidebar-list]')

/** Multi-selection state for the Bots sidebar, scoped independently from Projects. */
export function useBotSidebarSelection(args: {
  readonly entries: readonly BotSidebarSelectionEntry[]
  readonly activeWorkspaceId: string | null
  readonly activeGroupId: string | null | undefined
}) {
  const { entries, activeWorkspaceId, activeGroupId } = args
  const activeEntryId = useMemo(
    () =>
      entries.find((entry) =>
        entry.kind === 'group'
          ? activeGroupId === entry.group.id
          : activeWorkspaceId === folderWorkspaceKey(entry.home.id)
      )?.id ?? null,
    [entries, activeGroupId, activeWorkspaceId]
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

  const rowSelection = useMemo(
    () => createRowSelection({ updateSelectionForGesture, selectForContextMenu, clearSelection }),
    [updateSelectionForGesture, selectForContextMenu, clearSelection]
  )
  const selectionForEntry = useCallback(
    (entry: BotSidebarSelectionEntry) => rowSelection(entry, selectedKeys),
    [rowSelection, selectedKeys]
  )
  const latestKeys = useRef(selectedKeys)
  useLayoutEffect(() => {
    latestKeys.current = selectedKeys
  }, [selectedKeys])
  const clearAfterDrop = useCallback(() => {
    if (latestKeys.current === selectedKeys) {
      clearSelection()
    }
  }, [clearSelection, selectedKeys])
  return { selectionForEntry, selectedEntries, clearSelection: clearAfterDrop }
}

// Bind gestures only for visible entries and reuse them while the row's selection flags match.
function createRowSelection({
  updateSelectionForGesture,
  selectForContextMenu,
  clearSelection
}: Pick<
  ListMultiSelection<BotSidebarSelectionEntry>,
  'updateSelectionForGesture' | 'selectForContextMenu' | 'clearSelection'
>) {
  // The list rebuilds its entries when any bot changes. Only reuse gestures for an unchanged entry.
  const rows = new WeakMap<
    Bot | BotGroup,
    { entry: BotSidebarSelectionEntry; selection: BotSidebarRowSelection }
  >()
  const onClearSelection = () => clearSelection()
  return (entry: BotSidebarSelectionEntry, selectedKeys: ReadonlySet<string>) => {
    const isMultiSelected = selectedKeys.has(entry.id)
    const isBatchSelection = selectedKeys.size > 1
    const owner = entry.kind === 'bot' ? entry.bot : entry.group
    const previous = rows.get(owner)
    if (
      previous?.selection.isMultiSelected === isMultiSelected &&
      previous.selection.isBatchSelection === isBatchSelection &&
      shallow(previous.entry, entry)
    ) {
      return previous.selection
    }
    const next: BotSidebarRowSelection = {
      isMultiSelected,
      isBatchSelection,
      onSelectionGesture: (event) => updateSelectionForGesture(event, entry),
      onContextMenuSelect: () => selectForContextMenu(entry),
      onClearSelection
    }
    rows.set(owner, { entry, selection: next })
    return next
  }
}
