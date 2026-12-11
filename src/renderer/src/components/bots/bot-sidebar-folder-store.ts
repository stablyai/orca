// Bots sidebar folders are a per-desktop display choice, so they live in this profile's UI state, never on a bot.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  botSidebarFolderKey,
  botSidebarFolderOf,
  createBotSidebarFolder,
  deleteBotSidebarFolder,
  moveBotToSidebarFolder,
  renameBotSidebarFolder,
  type BotSidebarFolderState
} from '../../../../shared/bots/bot-sidebar-folders'

export function readBotSidebarFolders(): BotSidebarFolderState {
  return useAppStore.getState().botSidebarFolders
}

function write(next: BotSidebarFolderState): void {
  useAppStore.getState().setBotSidebarFolders(next)
}

export function useBotSidebarFolders(): BotSidebarFolderState {
  return useAppStore((s) => s.botSidebarFolders)
}

function setFolded(folderId: string, folded: boolean): void {
  const { collapsedGroups, toggleCollapsedGroup } = useAppStore.getState()
  const key = botSidebarFolderKey(folderId)
  if (collapsedGroups.has(key) !== folded) {
    toggleCollapsedGroup(key)
  }
}

export const botSidebarFolderActions = {
  /** Creates a folder, and moves `botKey` into it when given. */
  create(name: string, botKey?: string): void {
    const id = createNonSecureContextUuid()
    let next = createBotSidebarFolder(readBotSidebarFolders(), { id, name })
    if (botKey) {
      next = moveBotToSidebarFolder(next, botKey, id)
    }
    write(next)
  },
  rename(folderId: string, name: string): void {
    write(renameBotSidebarFolder(readBotSidebarFolders(), folderId, name))
  },
  delete(folderId: string): void {
    setFolded(folderId, false)
    write(deleteBotSidebarFolder(readBotSidebarFolders(), folderId))
  },
  moveBot(botKey: string, folderId: string | null): void {
    const wasInFolder = botSidebarFolderOf(readBotSidebarFolders(), botKey) !== null
    const next = moveBotToSidebarFolder(readBotSidebarFolders(), botKey, folderId)
    // Taken out of a folder (dropped below the rows), it lands last once the top level has an order.
    write(
      folderId === null && wasInFolder && next.topOrder.length > 0
        ? { ...next, topOrder: [...next.topOrder.filter((id) => id !== botKey), botKey] }
        : next
    )
    // A bot dropped into a folded folder is shown where it went.
    if (folderId) {
      setFolded(folderId, false)
    }
  },
  setTopOrder(topOrder: string[]): void {
    write({ ...readBotSidebarFolders(), topOrder })
  },
  setSticky(sticky: boolean): void {
    const { sticky: _was, ...rest } = readBotSidebarFolders()
    write(sticky ? { ...rest, sticky: true } : rest)
  },
  toggleFolded(folderId: string): void {
    useAppStore.getState().toggleCollapsedGroup(botSidebarFolderKey(folderId))
  }
}

/** Unfolds the folder holding a bot, so a reveal (search, Cmd+K, Reveal current) can reach its row. */
export function unfoldBotSidebarFolderOf(entryKey: string): void {
  const folderId = botSidebarFolderOf(readBotSidebarFolders(), entryKey)
  if (folderId) {
    setFolded(folderId, false)
  }
}

export type BotSidebarFolderDialog =
  | { kind: 'create'; botKey?: string }
  | { kind: 'rename'; folderId: string }
  | { kind: 'delete'; folderId: string }

// Menus that ask for a dialog unmount as they close, so the request lives here and the section draws it.
let dialog: BotSidebarFolderDialog | null = null
const dialogListeners = new Set<() => void>()

export function openBotSidebarFolderDialog(next: BotSidebarFolderDialog | null): void {
  dialog = next
  dialogListeners.forEach((listener) => listener())
}

export function useBotSidebarFolderDialog(): BotSidebarFolderDialog | null {
  return useSyncExternalStore(
    (listener) => {
      dialogListeners.add(listener)
      return () => dialogListeners.delete(listener)
    },
    () => dialog
  )
}
