import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import {
  type ListMultiSelection,
  useListMultiSelection
} from '@/lib/list-interaction/use-list-multi-selection'
import { shallow } from '@/store/shallow'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotSidebarEntry as BotSidebarListEntry } from '#shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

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

/** Cancel in the question about the selected rows leaves them selected. */
const isInDeleteQuestion = (target: Element): boolean =>
  target.closest('[data-asks-about-selection], [role="dialog"], [data-slot="dialog-overlay"]') !==
  null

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
    getScope: getBotSidebarScope,
    keepsSelection: isInDeleteQuestion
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

  const latestKeys = useRef(selectedKeys)
  useLayoutEffect(() => {
    latestKeys.current = selectedKeys
  }, [selectedKeys])
  const clearIfStill = useCallback(
    (keys: ReadonlySet<string>) => () => {
      if (latestKeys.current === keys) {
        clearSelection()
      }
    },
    [clearSelection]
  )
  const clearIfUnchanged = useMemo(() => clearIfStill(selectedKeys), [clearIfStill, selectedKeys])

  const rowSelection = useMemo(
    () =>
      createRowSelection({
        updateSelectionForGesture,
        selectForContextMenu,
        clearSelection,
        clearIfStill
      }),
    [updateSelectionForGesture, selectForContextMenu, clearSelection, clearIfStill]
  )
  const selectionForEntry = useCallback(
    (entry: BotSidebarSelectionEntry) => rowSelection(entry, selectedKeys),
    [rowSelection, selectedKeys]
  )
  return { selectionForEntry, selectedEntries, clearSelection: clearIfUnchanged }
}

// Bind gestures only for visible entries and reuse them while the row's selection flags match.
// A selected row clears only the selection it was drawn with, so it is bound again when that changes.
function createRowSelection({
  updateSelectionForGesture,
  selectForContextMenu,
  clearSelection,
  clearIfStill
}: Pick<
  ListMultiSelection<BotSidebarSelectionEntry>,
  'updateSelectionForGesture' | 'selectForContextMenu' | 'clearSelection'
> & { clearIfStill: (keys: ReadonlySet<string>) => () => void }) {
  // The list rebuilds its entries when any bot changes. Only reuse gestures for an unchanged entry.
  const rows = new WeakMap<
    Bot | BotGroup,
    {
      entry: BotSidebarSelectionEntry
      selection: BotSidebarRowSelection
      keys: ReadonlySet<string>
    }
  >()
  const clearNow = () => clearSelection()
  return (entry: BotSidebarSelectionEntry, selectedKeys: ReadonlySet<string>) => {
    const isMultiSelected = selectedKeys.has(entry.id)
    const isBatchSelection = selectedKeys.size > 1
    const owner = entry.kind === 'bot' ? entry.bot : entry.group
    const previous = rows.get(owner)
    if (
      previous?.selection.isMultiSelected === isMultiSelected &&
      previous.selection.isBatchSelection === isBatchSelection &&
      (!isMultiSelected || previous.keys === selectedKeys) &&
      shallow(previous.entry, entry)
    ) {
      return previous.selection
    }
    const selection: BotSidebarRowSelection = {
      isMultiSelected,
      isBatchSelection,
      onSelectionGesture: (event) => updateSelectionForGesture(event, entry),
      onContextMenuSelect: () => selectForContextMenu(entry),
      onClearSelection: isMultiSelected ? clearIfStill(selectedKeys) : clearNow
    }
    rows.set(owner, { entry, selection, keys: selectedKeys })
    return selection
  }
}
