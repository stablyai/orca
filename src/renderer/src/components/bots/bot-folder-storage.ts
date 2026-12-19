import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readFolderLayout, type BotFolder, type FolderLayout } from './bot-sidebar-folders'
import {
  BOT_FOLDER_KEY as key,
  notifyBotFolders,
  subscribeBotFolders
} from './bot-folder-preference'

const empty = readFolderLayout(null)
const noLayout = () => null
const skip = () => () => {}

function readRaw(): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function parseLayout(raw: string | null): FolderLayout {
  try {
    return raw ? readFolderLayout(raw) : empty
  } catch {
    return empty
  }
}

export function useBotFolders(enabled: boolean): FolderLayout {
  const raw = useSyncExternalStore(
    enabled ? subscribeBotFolders : skip,
    enabled ? readRaw : noLayout,
    noLayout
  )
  return useMemo(() => parseLayout(raw), [raw])
}

export async function saveFolders(edit: (layout: FolderLayout) => FolderLayout): Promise<boolean> {
  const commit = (): boolean => {
    const before = readFolderLayout(localStorage.getItem(key))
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
  if (!parseLayout(readRaw()).folders.some(containsEntry)) {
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
