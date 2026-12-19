import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readFolderLayout, type BotFolder, type FolderLayout } from './bot-sidebar-folders'
import {
  BOT_FOLDER_KEY as key,
  notifyBotFolders,
  subscribeBotFolders
} from './bot-folder-preference'

const empty = readFolderLayout(null)
let snapshot = empty
let last: string | null = null
function current(): FolderLayout {
  const raw = localStorage.getItem(key)
  if (raw !== last) {
    snapshot = readFolderLayout(raw)
    last = raw
  }
  return snapshot
}
function read(): FolderLayout {
  try {
    return current()
  } catch {
    return empty
  }
}
export function useBotFolders(enabled: boolean): FolderLayout {
  return useSyncExternalStore(subscribeBotFolders, enabled ? read : () => empty, () => empty)
}
export async function saveFolders(edit: (layout: FolderLayout) => FolderLayout): Promise<boolean> {
  const commit = (): boolean => {
    const before = current()
    const next = edit(before)
    if (next === before) {
      return false
    }
    if (next.folders.length || next.loose.length) {
      localStorage.setItem(key, JSON.stringify(next))
    } else {
      localStorage.removeItem(key)
    }
    notifyBotFolders()
    return true
  }
  try {
    return navigator.locks ? await navigator.locks.request(key, commit) : commit()
  } catch {
    toast.error(translate('bots.folders.saveFailed', 'Could not save bot folders on this device.'))
    return false
  }
}
export function unfoldBotFolder(entryId: string): boolean {
  const containsEntry = (f: BotFolder) => f.folded && f.keys.includes(entryId)
  if (!read().folders.some(containsEntry)) {
    return false
  }
  void saveFolders((layout) => {
    const folder = layout.folders.find(containsEntry)
    if (!folder) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((f) => (f === folder ? { ...f, folded: false } : f))
    }
  })
  return true
}
