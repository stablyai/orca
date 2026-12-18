import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  applyBotSidebarFolderDrop,
  botSidebarFolderRowId,
  hasCustomBotSidebarFolders,
  moveBotToSidebarFolder,
  sectionBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-folders'
import {
  botSidebarFolderDropTarget,
  rowIdsAfterReorder
} from '../../../../shared/bots/bot-sidebar-folder-drag'
import type { Bot } from '../../../../shared/bot-types'
import { mapSidebarProjectGroupDropIndexToSiblingInsertIndex } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarDragFrame'
import { BotSidebarFolderHeader, type BotSidebarFolderRow } from './BotSidebarFolders'

type Owner = { sidebarOrder?: number; name: string }
type ListedEntry = { id: string; home: { isUnread?: boolean } } & (
  | { kind: 'bot'; bot: Owner }
  | { kind: 'group'; group: Owner & Pick<BotGroup, 'members' | 'threads'> }
)
type EntryFacts = {
  bot: Pick<Bot, 'hostId' | 'id'>
  status: string
  attention: boolean
  unread: boolean
}

/**
 * The Bots list's custom folders with its drag-reorder: the rows (folder headers with their members
 * under them), the drag that orders and saves them, and the header row itself. Without custom
 * folders (or in a popped-out window, which keeps the official scoped list) the rows are the entries
 * as they are and drags save as before.
 */
export function useBotFolders<E extends ListedEntry & BotSidebarSelectionEntry>(
  entries: readonly E[],
  savedEntries: readonly E[],
  savedFacts: readonly EntryFacts[],
  listRef: React.RefObject<HTMLDivElement | null>,
  draggable: boolean
) {
  const list = useBotSidebarFolderList(entries, savedEntries, savedFacts, !isMainWindow())
  const drag = useBotSidebarReorder(entries, listRef, draggable, list)
  const { withHeaders } = list
  const folders = useMemo(
    () => ({
      ...list,
      /** Wraps the list's row renderer; folder headers draw here, every other row goes to `render`. */
      wrap: <Rest extends unknown[]>(
        openNewBot: () => void,
        render: (entry: E, index: number, ...rest: Rest) => React.ReactNode
      ) => withHeaders(drag, draggable, openNewBot, render)
    }),
    [list, withHeaders, drag, draggable]
  )
  return { folders, drag }
}

function useBotSidebarFolderList<E extends ListedEntry>(
  entries: readonly E[],
  savedEntries: readonly E[],
  savedFacts: readonly EntryFacts[],
  windowScoped: boolean
) {
  const manual = useAppStoreKey('botSidebarView', (view) => view.sortBy === 'manual')
  const factsByKey = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [savedFacts]
  )
  const { active, rows } = useBotSidebarFolderRows(
    entries,
    savedEntries,
    factsByKey,
    manual,
    !windowScoped
  )
  const commitDrop = useBotSidebarFolderDrop(rows)
  const newBotIntoFolder = useNewBotIntoFolder()
  return useMemo(
    () => ({
      active,
      rows,
      commitDrop,
      /** With folders, a row's order is its place in the list; otherwise its host's saved order. */
      tabOrder: (row: E | BotSidebarFolderRow, index: number): number =>
        active || row.kind === 'folder'
          ? index
          : ((row.kind === 'bot' ? row.bot : row.group).sidebarOrder ?? -1),
      /** The new bot form's close and made: a bot made from a folder's menu lands in that folder. */
      newBotDialog: (close: () => void) => ({
        onClose: (): void => {
          close()
          newBotIntoFolder.closed()
        },
        onMade: newBotIntoFolder.made
      }),
      /**
       * Wraps the list's row renderer: folder headers draw here (draggable like the rows, and lit up
       * as the folder a dragged bot would land in); every other row goes to `render`.
       */
      withHeaders:
        <Rest extends unknown[]>(
          drag: FolderListDrag,
          draggable: boolean,
          openNewBot: () => void,
          render: (entry: E, index: number, ...rest: Rest) => React.ReactNode
        ) =>
        (row: E | BotSidebarFolderRow, index: number, ...rest: Rest): React.ReactNode => {
          if (row.kind !== 'folder') {
            return render(row, index, ...rest)
          }
          const target = active ? dropTargetOf(rows, drag.state) : null
          const rowDrag: BotSidebarEntryDrag | undefined = draggable
            ? {
                index,
                dragging: drag.state.draggingGroupId === row.id,
                settling: drag.state.draggingGroupId !== null,
                offset: drag.offsets?.get(row.id) ?? 0,
                onPointerDown: (event) => drag.onHandlePointerDown(event, row.id)
              }
            : undefined
          return (
            <BotSidebarDragFrame id={row.id} drag={rowDrag}>
              <BotSidebarFolderHeader
                row={row}
                draggable={draggable}
                dropTarget={target === row.folder.id}
                onNewBotHere={() => {
                  newBotIntoFolder.arm(row.folder.id)
                  openNewBot()
                }}
              />
            </BotSidebarDragFrame>
          )
        }
    }),
    [active, rows, commitDrop, newBotIntoFolder]
  )
}

/** What the folder headers read from the list's drag. */
type FolderListDrag = {
  state: { draggingGroupId: string | null; dropIndex: number | null }
  offsets?: ReadonlyMap<string, number>
  onHandlePointerDown: (event: React.PointerEvent<HTMLElement>, id: string) => void
}

/** The folder a dragged bot would join where it hangs now; null with no drag or a dragged header. */
function dropTargetOf(
  rows: readonly { id: string }[],
  state: FolderListDrag['state']
): string | null {
  const { draggingGroupId: draggingId, dropIndex } = state
  if (draggingId === null || dropIndex === null) {
    return null
  }
  const ids = rows.map((row) => row.id)
  const sourceIndex = ids.indexOf(draggingId)
  if (sourceIndex === -1) {
    return null
  }
  const slot = mapSidebarProjectGroupDropIndexToSiblingInsertIndex({
    sidebarDropIndex: dropIndex,
    sourceIndex,
    siblingCount: ids.length - 1
  })
  return botSidebarFolderDropTarget(ids, draggingId, slot)
}

/**
 * The Bots list split into folders: header rows with their members under them, folded folders
 * listing their header alone. Without custom folders, the entries as they are.
 */
function useBotSidebarFolderRows<E extends ListedEntry>(
  entries: readonly E[],
  savedEntries: readonly E[],
  factsByKey: ReadonlyMap<string, EntryFacts>,
  manual: boolean,
  enabled: boolean
): { active: boolean; rows: readonly (E | BotSidebarFolderRow)[] } {
  const folders = useAppStoreKey('botSidebarFolders')
  const active = enabled && hasCustomBotSidebarFolders(folders)
  const groupStatus = useGroupStatusByKey(savedEntries, active)
  const rows = useMemo(() => {
    if (!active) {
      return entries
    }
    // Counts read every saved member, as a contact group counts friends a filter hides.
    const allBySection = sectionBotSidebarEntries(folders, savedEntries, false)
    const shownBySection = sectionBotSidebarEntries(folders, entries, manual)
    return shownBySection.flatMap(({ folder, entries: shown }, index) => {
      const members = allBySection[index]!.entries
      let working = 0
      let unread = 0
      let attention = 0
      let needsYou: string | null = null
      for (const entry of members) {
        const facts = factsByKey.get(entry.id)
        // A group has no preview facts; its dot is the one its row shows.
        const group = groupStatus.get(entry.id)
        if (facts?.status === 'working' || facts?.status === 'monitoring' || group === 'working') {
          working += 1
        }
        if (facts ? facts.unread : entry.home.isUnread === true) {
          unread += 1
        }
        if (facts?.attention || group === 'permission') {
          attention += 1
          needsYou ??= entry.id
        }
      }
      const header: BotSidebarFolderRow = {
        kind: 'folder',
        id: botSidebarFolderRowId(folder.id),
        folder,
        total: members.length,
        working,
        unread,
        attention,
        needsYou
      }
      return [header, ...(folder.collapsed ? [] : shown)]
    })
  }, [active, entries, savedEntries, folders, factsByKey, groupStatus, manual])
  return { active, rows }
}

const EMPTY_GROUP_STATUS: ReadonlyMap<string, 'working' | 'permission'> = new Map()

const createGroupStatusSelector = () =>
  createAgentStatusEpochSelector(
    (state: AppState, entries: readonly ListedEntry[], active: boolean) => {
      if (!active) {
        return EMPTY_GROUP_STATUS
      }
      const now = Date.now()
      const byKey = new Map<string, 'working' | 'permission'>()
      for (const entry of entries) {
        const status =
          entry.kind === 'group'
            ? botGroupStatus(entry.group, state.agentStatusByPaneKey, now)
            : null
        if (status) {
          byKey.set(entry.id, status)
        }
      }
      return byKey
    }
  )

/** Each group's dot (working or needs-you), as its own row shows it, for its folder's counts. */
function useGroupStatusByKey(
  entries: readonly ListedEntry[],
  active: boolean
): ReadonlyMap<string, 'working' | 'permission'> {
  const [select] = useState(createGroupStatusSelector)
  return useAppStore((state) => select(state, entries, active))
}

/**
 * Turns the list reorder's per-row commits into one folder change. The drag reports each moved row's
 * new index in one synchronous loop, so the batch settles in a microtask.
 */
function useBotSidebarFolderDrop(
  rows: readonly { id: string }[]
): (id: string, index: number, draggedId?: string) => void {
  const rowIdsRef = useRef<string[]>([])
  useLayoutEffect(() => {
    rowIdsRef.current = rows.map((row) => row.id)
  }, [rows])
  const pending = useRef<{ updates: Map<string, number>; draggedId?: string } | null>(null)
  return useCallback((id: string, index: number, draggedId?: string) => {
    if (pending.current) {
      pending.current.updates.set(id, index)
      return
    }
    pending.current = { updates: new Map([[id, index]]), draggedId }
    queueMicrotask(() => {
      const batch = pending.current
      pending.current = null
      if (!batch) {
        return
      }
      const before = rowIdsRef.current
      const after = rowIdsAfterReorder(before, batch.updates)
      useAppStore
        .getState()
        .updateBotSidebarFolders((current) =>
          applyBotSidebarFolderDrop(current, before, after, batch.draggedId)
        )
    })
  }, [])
}

/**
 * "New bot in this folder": the bot the new bot dialog closes with joins that folder. Closing it
 * without a bot, or opening it from anywhere else, leaves new bots in Ungrouped.
 */
function useNewBotIntoFolder(): {
  arm: (folderId: string) => void
  made: (made: Pick<Bot, 'hostId' | 'id'>) => void
  closed: () => void
} {
  const folderIdRef = useRef<string | null>(null)
  return useMemo(
    () => ({
      arm: (folderId: string) => {
        folderIdRef.current = folderId
      },
      made: (made: Pick<Bot, 'hostId' | 'id'>) => {
        const folderId = folderIdRef.current
        folderIdRef.current = null
        if (folderId !== null) {
          useAppStore
            .getState()
            .updateBotSidebarFolders((current) =>
              moveBotToSidebarFolder(current, botSidebarEntryKey(made), folderId)
            )
        }
      },
      closed: () => {
        folderIdRef.current = null
      }
    }),
    []
  )
}
