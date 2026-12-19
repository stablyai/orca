import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readFolderLayout, type BotFolder, type FolderLayout } from './bot-sidebar-folders'
import {
  BOT_FOLDER_KEY as key,
  notifyBotFolders,
  subscribeBotFolders
} from './bot-folder-preference'

type Snapshot = { raw: string | null; layout: FolderLayout }
const empty: Snapshot = { raw: null, layout: readFolderLayout(null) }
const readEmpty = () => empty
const skip = () => () => {}

// Mounted sidebars own the snapshot, including any embedded folder icons.
let cached: WeakRef<Snapshot> | undefined
function current(raw = localStorage.getItem(key)): Snapshot {
  if (raw === null) {
    return empty
  }
  const previous = cached?.deref()
  if (previous?.raw === raw) {
    return previous
  }
  const snapshot = { raw, layout: readFolderLayout(raw) }
  cached = new WeakRef(snapshot)
  return snapshot
}

function read(): Snapshot {
  try {
    return current()
  } catch {
    return empty
  }
}

export function useBotFolders(enabled: boolean): FolderLayout {
  return useSyncExternalStore(
    enabled ? subscribeBotFolders : skip,
    enabled ? read : readEmpty,
    readEmpty
  ).layout
}

let lockDatabase: ReturnType<typeof indexedDbConnection> | undefined

// HTTP origins lack Web Locks. IndexedDB serializes readwrite callbacks on the same store across tabs.
async function commitWithDatabaseLock(commit: () => boolean): Promise<boolean> {
  lockDatabase ??= indexedDbConnection(indexedDB, key, 1, (db) => db.createObjectStore('lock'))
  const transaction = (await lockDatabase()).transaction('lock', 'readwrite')
  const done = committedTransaction(transaction)
  let saved = false
  transaction.objectStore('lock').get(key).onsuccess = () => {
    try {
      saved = commit()
    } catch {
      transaction.abort()
    }
  }
  await done
  return saved
}

export async function saveFolders(
  edit: (layout: FolderLayout) => FolderLayout,
  recoverOnCreate = false
): Promise<boolean> {
  const commit = (): boolean => {
    const raw = localStorage.getItem(key)
    let before: FolderLayout
    try {
      before = current(raw).layout
    } catch (error) {
      if (!recoverOnCreate || !raw) {
        throw error
      }
      localStorage.setItem(`${key}.invalid`, raw)
      before = empty.layout
    }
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
    return navigator.locks
      ? await navigator.locks.request(key, commit)
      : await commitWithDatabaseLock(commit)
  } catch {
    toast.error(translate('bots.folders.saveFailed', 'Could not save bot folders on this device.'))
    return false
  }
}
export function unfoldBotFolder(entryId: string, current: () => boolean): boolean {
  const containsEntry = (f: BotFolder) => f.folded && f.keys.includes(entryId)
  const original = read().layout.folders.find(containsEntry)
  if (!original) {
    return false
  }
  void saveFolders((layout) => {
    const folder = layout.folders.find(containsEntry)
    if (!current() || !folder || folder.id !== original.id) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((f) => (f === folder ? { ...f, folded: false } : f))
    }
  })
  return true
}
