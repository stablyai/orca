import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  botFolderFoldKey,
  botFolderMirrorOf,
  normalizeBotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  adoptBotFolderMirror,
  adoptOnlyNewFolders,
  readFolderLayout,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'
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

const unavailable = { ...empty }
function read(): Snapshot {
  try {
    return current()
  } catch {
    return unavailable
  }
}

let requested: string | undefined
let adoptTicket = 0
let externalFoldersReady = false
// A phone folder the desktop has not saved yet. Mirror writes stay off until it lands.
let holdMirror = false

/** A folder list this window did not just write, into the same localStorage save as a desktop edit. */
async function adoptExternalBotFolders(raw: unknown): Promise<boolean> {
  const signature = JSON.stringify(normalizeBotFolderMirror(raw))
  // A matching echo is the latest write. Older adoptions still in flight must not land after it.
  adoptTicket += 1
  if (signature === requested) {
    holdMirror = false
    return true
  }
  const ticket = adoptTicket
  let saved = false
  try {
    saved = await saveFolders((layout) =>
      ticket === adoptTicket ? adoptBotFolderMirror(layout, raw) : layout
    )
  } catch {
    return false
  }
  if (ticket !== adoptTicket) {
    return false
  }
  if (saved || signature === JSON.stringify(botFolderMirrorOf(read().layout))) {
    requested = signature
    holdMirror = false
    return true
  }
  holdMirror = true
  return false
}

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
    if (!enabled || isWebClientLocation()) {
      return
    }
    let cancel = false
    const unsubscribe = window.api?.ui?.onBotSidebarFolders?.((folders) => {
      void adoptExternalBotFolders(folders)
    })
    void (async () => {
      const rawBefore = (() => {
        try {
          return localStorage.getItem(key)
        } catch {
          return null
        }
      })()
      let adopted = true
      try {
        const ui = await window.api?.ui?.get?.()
        if (!cancel && ui) {
          let rawDuring = rawBefore
          try {
            rawDuring = localStorage.getItem(key)
          } catch {
            rawDuring = rawBefore
          }
          // A rename or delete that saved while this read was out is newer than the mirror.
          // Keep it, and only add folders this device does not have yet.
          if (rawDuring !== rawBefore) {
            adopted = await saveFolders((layout) =>
              adoptOnlyNewFolders(layout, ui.botSidebarFolders)
            )
            // No new folder to add: the desktop edit that landed during the read stands.
            if (!adopted) {
              const known = new Set(read().layout.folders.map((folder) => folder.id))
              const pending = normalizeBotFolderMirror(ui.botSidebarFolders).folders.some(
                (folder) => !known.has(folder.id)
              )
              adopted = !pending
            }
          } else {
            adopted = await adoptExternalBotFolders(ui.botSidebarFolders)
          }
        }
      } catch {
        // A missed read keeps this device's folders; the next push adopts a phone change.
        adopted = false
      }
      if (cancel) {
        return
      }
      externalFoldersReady = true
      if (!adopted) {
        holdMirror = true
        return
      }
      const current = read()
      if (current !== unavailable && !holdMirror) {
        void mirrorFolders(current.layout)
      }
    })()
    return () => {
      cancel = true
      externalFoldersReady = false
      unsubscribe?.()
    }
  }, [enabled])
  useEffect(() => {
    if (
      externalFoldersReady &&
      !holdMirror &&
      enabled &&
      snapshot !== unavailable &&
      !isWebClientLocation() &&
      snapshot === read()
    ) {
      void mirrorFolders(snapshot.layout)
    }
  }, [enabled, snapshot])
  return snapshot.layout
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
    offerRetry = false
  }: { recoverOnCreate?: boolean; offerRetry?: boolean } = {}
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
    notifyBotFolders(raw)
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
