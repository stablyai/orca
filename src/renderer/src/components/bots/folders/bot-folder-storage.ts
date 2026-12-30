import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  BOT_SIDEBAR_KEY_LIMIT,
  type BotFolderMirror,
  botFolderFoldKey,
  botFolderMirrorOf
} from '../../../../../shared/bots/folders/bot-folder-mirror'
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  rootOrder,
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
// A fold is mirrored immediately, before its save completes. Keep the same order on that write.
let manual: BotFolderMirror['manual']
async function mirrorFolders(layout: FolderLayout): Promise<void> {
  const set = window.api?.ui?.set
  if (!set) {
    return
  }
  const botSidebarFolders = botFolderMirrorOf(layout)
  if (manual) {
    botSidebarFolders.manual = manual
  }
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

export function useBotFolders(
  enabled: boolean,
  mirrorOrder: readonly string[] | null,
  pins: readonly string[]
): FolderLayout {
  const snapshot = useSyncExternalStore(
    enabled ? subscribeBotFolders : subscribeToNothing,
    enabled ? read : readEmpty,
    readEmpty
  )
  const ids = useShallow((order: typeof mirrorOrder) => order)(mirrorOrder)
  useEffect(() => {
    const currentPins = readBotPins()
    if (
      !enabled ||
      snapshot === unavailable ||
      isWebClientLocation() ||
      isSecondaryAppWindow() ||
      pins !== currentPins.keys ||
      snapshot !== read()
    ) {
      return
    }
    const { layout } = snapshot
    if (currentPins.unread || ids === null) {
      // Pins are saved independently. Missing hosts must not delay an explicit unpin.
      manual = currentPins.unread
        ? undefined
        : {
            pins: pins.slice(0, BOT_SIDEBAR_KEY_LIMIT),
            ...(pins.length > BOT_SIDEBAR_KEY_LIMIT && { truncated: true })
          }
      void mirrorFolders(layout)
      return
    }
    const placed = new Set([...layout.loose, ...layout.folders.flatMap((folder) => folder.keys)])
    const order = rootOrder(
      layout,
      ids.filter((id) => !placed.has(id))
    )
    // Groups and stale keys cannot appear in the roster. Keep them from using up its budget.
    const visible = new Set([...ids, ...layout.folders.map((folder) => `folder:${folder.id}`)])
    const entries = order.filter((key) => visible.has(key))
    const pinned = pins.filter((key) => visible.has(key))
    manual = {
      order: entries.slice(0, BOT_SIDEBAR_KEY_LIMIT),
      pins: pinned.slice(0, BOT_SIDEBAR_KEY_LIMIT),
      ...(Math.max(entries.length, pinned.length) > BOT_SIDEBAR_KEY_LIMIT && { truncated: true })
    }
    void mirrorFolders(layout)
  }, [enabled, snapshot, ids, pins])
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
