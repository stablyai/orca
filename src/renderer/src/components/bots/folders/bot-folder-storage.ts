import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  botFolderFoldKey,
  botFolderMirrorOf
} from '../../../../../shared/bots/folders/bot-folder-mirror'
import { useEffect, useSyncExternalStore } from 'react'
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

const pendingFolds = new Map<string, { folded: boolean }>()

// Ownership needs the latest click immediately, but only committed folds belong in persisted UI.
function publishMainFolds(folders: readonly Pick<BotFolder, 'id' | 'folded'>[]): void {
  try {
    window.api?.ownership?.setBotFolderFolds?.(
      folders.flatMap(({ id, folded }) =>
        (pendingFolds.get(id)?.folded ?? folded) ? [botFolderFoldKey(id)] : []
      )
    )
  } catch (error) {
    console.warn('[window-ownership] Could not publish bot folder folds', error)
  }
}

let requested: string | undefined
async function mirrorFolders(layout: FolderLayout): Promise<void> {
  const botSidebarFolders = botFolderMirrorOf(layout)
  if (!isSecondaryAppWindow()) {
    publishMainFolds(botSidebarFolders.folders)
  }
  const set = window.api?.ui?.set
  if (!set) {
    return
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
    if (!isWebClientLocation() && !isSecondaryAppWindow()) {
      void mirrorFolders(next)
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

function findEntryFolder(
  folders: readonly BotFolder[],
  entryId: string,
  folderId?: string
): BotFolder | undefined {
  return folders.find(
    ({ id, keys }) => (folderId === undefined || id === folderId) && keys.includes(entryId)
  )
}

function isFolded(folder: BotFolder): boolean {
  return isSecondaryAppWindow()
    ? useAppStore.getState().collapsedGroups.has(botFolderFoldKey(folder.id))
    : folder.folded
}

export function readBotFolderEntryFolded(entryId: string, folderId: string): boolean | undefined {
  const folder = findEntryFolder(readBotFolders(), entryId, folderId)
  return folder && isFolded(folder)
}

/** Clicks and returning windows can supersede a fold before the shared layout lock is granted. */
export function setMainBotFolderFolds(folds: ReadonlyMap<string, boolean>): void {
  if (!folds.size) {
    return
  }
  const writes = new Map([...folds].map(([id, folded]) => [id, { folded }] as const))
  for (const [id, write] of writes) {
    pendingFolds.set(id, write)
  }
  const before = read()
  const publish = (snapshot: Snapshot) => {
    if (snapshot !== unavailable && !isWebClientLocation()) {
      publishMainFolds(botFolderMirrorOf(snapshot.layout).folders)
    }
  }
  publish(before)
  void saveFolders((layout) => {
    const folders = layout.folders.map((folder) => {
      const write = writes.get(folder.id)
      return write && pendingFolds.get(folder.id) === write && write.folded !== folder.folded
        ? { ...folder, folded: write.folded }
        : folder
    })
    return folders.some((folder, i) => folder !== layout.folders[i])
      ? { ...layout, folders }
      : layout
  }).then((saved) => {
    let withdrawn = false
    for (const [id, write] of writes) {
      if (pendingFolds.get(id) === write) {
        pendingFolds.delete(id)
        withdrawn = true
      }
    }
    if (withdrawn && !saved) {
      const snapshot = read()
      publish(snapshot === unavailable ? before : snapshot)
    }
  })
}

/** Main's fold is part of the shared layout; every other window folds for itself. */
export function toggleBotFolder({ id, folded }: BotFolder): void {
  if (isSecondaryAppWindow()) {
    appStoreActions.toggleCollapsedGroup(botFolderFoldKey(id))
    return
  }
  setMainBotFolderFolds(new Map([[id, !(pendingFolds.get(id)?.folded ?? folded)]]))
}

export function unfoldBotFolder(
  entryId: string,
  current: () => boolean,
  expectedFolder?: { id: string; onFailure: () => void }
): boolean {
  if (expectedFolder) {
    return unfoldAvatarFolder(entryId, current, expectedFolder)
  }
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

function unfoldAvatarFolder(
  entryId: string,
  current: () => boolean,
  expectedFolder: { id: string; onFailure: () => void }
): boolean {
  const original = findEntryFolder(readBotFolders(), entryId, expectedFolder.id)
  if (!original || !current()) {
    expectedFolder.onFailure()
    return false
  }
  if (!isFolded(original)) {
    return false
  }
  if (isSecondaryAppWindow()) {
    toggleBotFolder(original)
    return true
  }
  let failureReported = false
  void saveFolders((layout) => {
    const folder = findEntryFolder(layout.folders, entryId, original.id)
    if (!folder || !current()) {
      failureReported = true
      expectedFolder.onFailure()
      return layout
    }
    if (!folder.folded) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((f) => (f === folder ? { ...f, folded: false } : f))
    }
  }).then((saved) => {
    if (
      !saved &&
      !failureReported &&
      readBotFolderEntryFolded(entryId, expectedFolder.id) !== false
    ) {
      expectedFolder.onFailure()
    }
  })
  return true
}
