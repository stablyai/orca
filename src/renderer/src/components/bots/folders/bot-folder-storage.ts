import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  botFolderFoldKey,
  botFolderMirrorOf
} from '../../../../../shared/bots/folders/bot-folder-mirror'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { readFolderLayout, type BotFolder, type FolderLayout } from './bot-sidebar-folders'
import { isBotPin, readBotPins, saveBotPins } from '../sidebar/ordering/bot-pins'
import {
  BOT_FOLDER_KEY as key,
  notifyBotFolders,
  subscribeBotFolders
} from './bot-folder-preference'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type Snapshot = { raw: string | null; layout: FolderLayout }
const empty: Snapshot = { raw: null, layout: readFolderLayout(null) }
const readEmpty = () => empty
// Mounted sidebars own the snapshot, including any embedded folder icons.
const cached = new Map<string, WeakRef<Snapshot>>()
function current(storageKey: string, raw = localStorage.getItem(storageKey)): Snapshot {
  if (raw === null) {
    cached.delete(storageKey)
    return empty
  }
  const previous = cached.get(storageKey)?.deref()
  if (previous?.raw === raw) {
    return previous
  }
  const snapshot = { raw, layout: readFolderLayout(raw) }
  cached.set(storageKey, new WeakRef(snapshot))
  return snapshot
}

const unavailable = { ...empty }
function read(storageKey: string = key): Snapshot {
  try {
    return current(storageKey)
  } catch {
    return unavailable
  }
}

let requested: string | undefined
async function mirrorFolders(layout: FolderLayout): Promise<void> {
  const set = window.api?.ui?.set
  if (!set) {
    return
  }
  const botSidebarFolders = botFolderMirrorOf(layout)
  const signature = JSON.stringify(botSidebarFolders)
  if (signature === requested) {
    return
  }
  requested = signature
  try {
    await set({ botSidebarFolders })
  } catch {
    if (requested === signature) {
      requested = undefined
    }
  }
}

export function useBotFolders(enabled: boolean): FolderLayout {
  const snapshot = useSyncExternalStore(
    enabled ? subscribeBotFolders : subscribeToNothing,
    enabled ? read : readEmpty,
    readEmpty
  )
  useEffect(() => {
    if (enabled && snapshot !== unavailable && !isWebClientLocation() && snapshot === read()) {
      void mirrorFolders(snapshot.layout)
    }
  }, [enabled, snapshot])
  return snapshot.layout
}

/** The folders saved under another key, such as one bot's chat folders. */
export function useStoredFolders(storageKey: string): FolderLayout {
  const subscribe = useCallback(
    (fn: () => void) => subscribeBotFolders(fn, storageKey),
    [storageKey]
  )
  return useSyncExternalStore(subscribe, () => read(storageKey)).layout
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
  {
    recoverOnCreate = false,
    offerRetry = false,
    storageKey = key
  }: { recoverOnCreate?: boolean; offerRetry?: boolean; storageKey?: string } = {}
): Promise<boolean> {
  const commit = (): boolean => {
    const raw = localStorage.getItem(storageKey)
    let before: FolderLayout
    try {
      before = current(storageKey, raw).layout
    } catch (error) {
      if (!recoverOnCreate || !raw) {
        throw error
      }
      localStorage.setItem(`${storageKey}.invalid`, raw)
      before = empty.layout
    }
    const next = edit(before)
    if (next === before) {
      return false
    }
    if (next.folders.length || next.loose.length) {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } else {
      localStorage.removeItem(storageKey)
    }
    notifyBotFolders(raw, storageKey)
    return true
  }
  for (;;) {
    try {
      return navigator.locks
        ? await navigator.locks.request(key, commit)
        : await commitWithDatabaseLock(commit)
    } catch {
      const message = translate(
        'bots.folders.saveFailed',
        'Could not save bot folders on this device.'
      )
      if (!offerRetry) {
        toast.error(message)
        return false
      }
      const retry = await new Promise<boolean>((resolve) => {
        toast.error(message, {
          action: {
            label: translate('settings.bots.retry', 'Retry'),
            onClick: () => resolve(true)
          },
          onDismiss: () => resolve(false),
          onAutoClose: () => resolve(false)
        })
      })
      if (!retry) {
        return false
      }
    }
  }
}

export const readBotFolders = (): readonly BotFolder[] => read().layout.folders

/** Main's fold is part of the shared layout; every other window folds for itself. */
export function toggleBotFolder({ id, folded }: BotFolder): void {
  if (isSecondaryAppWindow()) {
    appStoreActions.toggleCollapsedGroup(botFolderFoldKey(id))
    return
  }
  const edit = (layout: FolderLayout): FolderLayout => ({
    ...layout,
    folders: layout.folders.map((f) => (f.id === id ? { ...f, folded: !folded } : f))
  })
  // Saving waits for a lock; a move started right after this click must already find the fold.
  const mirror = (layout: FolderLayout) => !isWebClientLocation() && void mirrorFolders(layout)
  mirror(edit(read().layout))
  void saveFolders(edit).then((saved) => saved || mirror(read().layout))
}

export function unfoldBotFolder(entryId: string, current: () => boolean): boolean {
  if (isSecondaryAppWindow()) {
    const { collapsedGroups } = useAppStore.getState()
    const folder = read().layout.folders.find(
      ({ id, keys }) => keys.includes(entryId) && collapsedGroups.has(botFolderFoldKey(id))
    )
    if (folder) {
      toggleBotFolder(folder)
    }
    return folder !== undefined
  }
  const direct = isBotPin(entryId)
  const pinsFolded = readBotPins().folded
  // Pinned opens for its own rows only: a pin, or a member of a pinned folder, open or not.
  const opens = (f: BotFolder) => f.folded || (pinsFolded && isBotPin(`folder:${f.id}`))
  const folders = direct ? [] : read().layout.folders
  const original = folders.find((f) => opens(f) && f.keys.includes(entryId))
  const listed = direct || isBotPin(`folder:${original?.id}`)
  const opensPins = pinsFolded && listed && current()
  if (opensPins) {
    saveBotPins(() => ({ folded: false }))
  }
  const containsEntry = (f: BotFolder) => f.folded && f.keys.includes(entryId)
  if (!original?.folded) {
    return opensPins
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
