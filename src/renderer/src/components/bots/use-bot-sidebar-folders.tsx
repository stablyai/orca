import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  applyBotSidebarFolderDrop,
  botSidebarFolderRowId,
  hasCustomBotSidebarFolders,
  moveBotToSidebarFolder,
  rowIdsAfterReorder,
  sectionBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-folders'
import type { Bot } from '../../../../shared/bot-types'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { BotSidebarDragFrame, type BotSidebarEntryDrag } from './BotSidebarEntry'
import {
  BotSidebarFolderHeader,
  createBotSidebarFolderNamed,
  type BotSidebarFolderRow
} from './BotSidebarFolders'

type Owner = { sidebarOrder?: number }
type ListedEntry = { id: string; home: { isUnread?: boolean } } & (
  | { kind: 'bot'; bot: Owner }
  | { kind: 'group'; group: Owner }
)
type EntryFacts = {
  bot: Pick<Bot, 'hostId' | 'id'>
  status: string
  attention: boolean
  unread: boolean
}

/**
 * Everything the Bots section needs for custom folders: its rows (folder headers with their members
 * under them), how a drag orders and saves them, and the header row itself. Without custom folders,
 * the rows are the entries as they are and drags save as before.
 */
export function useBotSidebarFolderList<E extends ListedEntry>(
  entries: readonly E[],
  savedEntries: readonly E[],
  savedFacts: readonly EntryFacts[],
  openNewBot: () => void
) {
  const t = useTranslate()
  const manual = useAppStore((s) => s.botSidebarView.sortBy === 'manual')
  const factsByKey = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [savedFacts]
  )
  const { active, rows } = useBotSidebarFolderRows(entries, savedEntries, factsByKey, manual)
  const commitDrop = useBotSidebarFolderDrop(rows)
  const newBotIntoFolder = useNewBotIntoFolder(savedEntries)
  const openNewBotRef = useRef(openNewBot)
  useLayoutEffect(() => {
    openNewBotRef.current = openNewBot
  }, [openNewBot])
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
      createFolder: (): void => {
        createBotSidebarFolderNamed(t('bots.folders.defaultName', 'New folder'))
      },
      renderHeader: (
        row: BotSidebarFolderRow,
        drag: BotSidebarEntryDrag | undefined,
        draggable: boolean
      ): React.JSX.Element => (
        <BotSidebarDragFrame id={row.id} drag={drag}>
          <BotSidebarFolderHeader
            row={row}
            draggable={draggable}
            onNewBotHere={() => {
              newBotIntoFolder(row.folder.id)
              openNewBotRef.current()
            }}
          />
        </BotSidebarDragFrame>
      )
    }),
    [active, rows, commitDrop, newBotIntoFolder, t]
  )
}

/**
 * The Bots list split into folders: header rows with their members under them, folded folders
 * listing their header alone. Without custom folders, the entries as they are.
 */
function useBotSidebarFolderRows<E extends { id: string; home: { isUnread?: boolean } }>(
  entries: readonly E[],
  savedEntries: readonly E[],
  factsByKey: ReadonlyMap<string, EntryFacts>,
  manual: boolean
): { active: boolean; rows: readonly (E | BotSidebarFolderRow)[] } {
  const folders = useAppStore((s) => s.botSidebarFolders)
  const active = hasCustomBotSidebarFolders(folders)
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
      for (const entry of members) {
        const facts = factsByKey.get(entry.id)
        if (facts?.status === 'working' || facts?.status === 'monitoring') {
          working += 1
        }
        if (facts ? facts.unread : entry.home.isUnread === true) {
          unread += 1
        }
        if (facts?.attention) {
          attention += 1
        }
      }
      const header: BotSidebarFolderRow = {
        kind: 'folder',
        id: botSidebarFolderRowId(folder.id),
        folder,
        total: members.length,
        working,
        unread,
        attention
      }
      return [header, ...(folder.collapsed ? [] : shown)]
    })
  }, [active, entries, savedEntries, folders, factsByKey, manual])
  return { active, rows }
}

/**
 * Turns the list reorder's per-row commits into one folder change. The drag reports each moved row's
 * new index in one synchronous loop, so the batch settles in a microtask.
 */
function useBotSidebarFolderDrop(
  rows: readonly { id: string }[]
): (id: string, index: number) => void {
  const rowIdsRef = useRef<string[]>([])
  useLayoutEffect(() => {
    rowIdsRef.current = rows.map((row) => row.id)
  }, [rows])
  const pending = useRef<Map<string, number> | null>(null)
  return useCallback((id: string, index: number) => {
    if (pending.current) {
      pending.current.set(id, index)
      return
    }
    pending.current = new Map([[id, index]])
    queueMicrotask(() => {
      const updates = pending.current
      pending.current = null
      if (!updates) {
        return
      }
      const before = rowIdsRef.current
      const after = rowIdsAfterReorder(before, updates)
      useAppStore
        .getState()
        .updateBotSidebarFolders((current) => applyBotSidebarFolderDrop(current, before, after))
    })
  }, [])
}

/** "New bot in this folder": the next bot to appear in the list joins that folder. */
function useNewBotIntoFolder(
  savedEntries: readonly { kind: string; id: string }[]
): (folderId: string) => void {
  const armed = useRef<{ folderId: string; known: Set<string>; until: number } | null>(null)
  const keysRef = useRef(savedEntries)
  useEffect(() => {
    keysRef.current = savedEntries
    const wait = armed.current
    if (!wait) {
      return
    }
    if (Date.now() > wait.until) {
      armed.current = null
      return
    }
    const added = savedEntries.filter((entry) => entry.kind === 'bot' && !wait.known.has(entry.id))
    if (added.length === 0) {
      return
    }
    armed.current = null
    useAppStore
      .getState()
      .updateBotSidebarFolders((current) =>
        added.reduce(
          (state, entry) => moveBotToSidebarFolder(state, entry.id, wait.folderId),
          current
        )
      )
  }, [savedEntries])
  return useCallback((folderId: string) => {
    armed.current = {
      folderId,
      known: new Set(keysRef.current.map((entry) => entry.id)),
      // Long enough to fill in the new bot dialog; a bot made much later goes to Ungrouped.
      until: Date.now() + 30 * 60_000
    }
  }, [])
}
