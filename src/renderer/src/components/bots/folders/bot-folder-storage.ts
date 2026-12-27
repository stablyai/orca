import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { botFolderFoldKey, botFolderMirrorOf } from '#shared/bots/folders/bot-folder-mirror'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import {
  isMainWindow,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { botFolderKey } from '#shared/bots/folders/bot-folder-tree'
import {
  botFolderPath,
  decodeFolderLayout,
  indexBotFolders,
  serializeFolderLayout,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'
import { unfoldBotFolders } from './bot-folder-ops'
import { isBotPin, readBotPins, saveBotPins } from '../sidebar/ordering/bot-pins'
import {
  BOT_FOLDER_KEY as key,
  notifyBotFolders,
  subscribeBotFolders
} from './bot-folder-preference'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type Snapshot = { raw: string | null } & ReturnType<typeof decodeFolderLayout>
const empty: Snapshot = { raw: null, ...decodeFolderLayout(null) }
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
  const snapshot = { raw, ...decodeFolderLayout(raw) }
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

let pendingToggles = new Map<string, number>()
const readPendingToggles = () => pendingToggles

function countToggle(id: string, delta: 1 | -1): void {
  const count = (pendingToggles.get(id) ?? 0) + delta
  pendingToggles = new Map(pendingToggles)
  if (count) {
    pendingToggles.set(id, count)
  } else {
    pendingToggles.delete(id)
  }
}

type InheritedFolds = (folders: readonly BotFolder[]) => ReadonlyMap<string, boolean>
let inheritedFolds: InheritedFolds | undefined

function withPendingFolds(
  layout: FolderLayout,
  toggles: ReadonlyMap<string, number>,
  inherited?: ReadonlyMap<string, boolean>
): FolderLayout {
  if (!toggles.size && !inherited?.size) {
    return layout
  }
  return {
    ...layout,
    folders: layout.folders.map((folder) => {
      const clicks = toggles.get(folder.id)
      const folded = clicks
        ? folder.folded !== (clicks % 2 === 1)
        : (inherited?.get(folder.id) ?? folder.folded)
      return folded === folder.folded ? folder : { ...folder, folded }
    })
  }
}

// A move out of main can happen while a reveal still keeps its local path open.
export function mirrorArrivingBotFolds(readFolds: InheritedFolds | undefined): void {
  if (!readFolds && !inheritedFolds) {
    return
  }
  inheritedFolds = readFolds
  void mirrorFolders()
}

let requested: string | undefined
async function mirrorFolders(snapshot = read()): Promise<void> {
  const set = window.api?.ui?.set
  if (!set || snapshot === unavailable || !isMainWindow() || isWebClientLocation()) {
    return
  }
  const { layout } = snapshot
  const botSidebarFolders = botFolderMirrorOf(
    withPendingFolds(layout, pendingToggles, inheritedFolds?.(layout.folders))
  )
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
  const toggles = useSyncExternalStore(
    enabled ? subscribeBotFolders : subscribeToNothing,
    readPendingToggles,
    readPendingToggles
  )
  useEffect(() => {
    if (!enabled || snapshot === unavailable || snapshot !== read()) {
      return
    }
    if (snapshot.hasInlineLinks) {
      void withFolderLock(() => {
        if (localStorage.getItem(key) !== snapshot.raw) {
          return false
        }
        writeLayout(snapshot.layout, snapshot.raw)
        return true
      })
    }
    void mirrorFolders(snapshot)
  }, [enabled, snapshot])
  return useMemo(() => withPendingFolds(snapshot.layout, toggles), [snapshot.layout, toggles])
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

async function withFolderLock(commit: () => boolean, offerRetry = false): Promise<boolean> {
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

function writeLayout(layout: FolderLayout, previous: string | null, onWrite?: () => void): void {
  if (layout.folders.length || layout.loose.length) {
    localStorage.setItem(key, serializeFolderLayout(layout))
  } else {
    localStorage.removeItem(key)
  }
  onWrite?.()
  notifyBotFolders(previous)
}

export function saveFolders(
  edit: (layout: FolderLayout) => FolderLayout,
  {
    recoverOnCreate = false,
    offerRetry = false,
    onWrite
  }: { recoverOnCreate?: boolean; offerRetry?: boolean; onWrite?: () => void } = {}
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
    writeLayout(next, raw, onWrite)
    return true
  }
  return withFolderLock(commit, offerRetry)
}

export const readBotFolders = (): readonly BotFolder[] => read().layout.folders

const foldRevisions = new Map<string, number>()
export const readBotFolderFoldRevision = (id: string): number => foldRevisions.get(id) ?? 0

function advanceBotFolderFoldRevision(id: string): void {
  foldRevisions.set(id, readBotFolderFoldRevision(id) + 1)
}

/** Main's fold is part of the shared layout; every other window folds for itself. */
export function toggleBotFolder({ id }: BotFolder): void {
  if (isSecondaryAppWindow()) {
    appStoreActions.toggleCollapsedGroup(botFolderFoldKey(id))
    return
  }
  const edit = (layout: FolderLayout): FolderLayout =>
    layout.folders.some((folder) => folder.id === id)
      ? {
          ...layout,
          folders: layout.folders.map((folder) =>
            folder.id === id ? { ...folder, folded: !folder.folded } : folder
          )
        }
      : layout
  // Saving waits for a lock; a move started right after this click must already find the fold.
  countToggle(id, 1)
  void mirrorFolders()
  notifyBotFolders()
  let written = false
  void saveFolders(edit, {
    onWrite: () => {
      written = true
      countToggle(id, -1)
      advanceBotFolderFoldRevision(id)
    }
  }).then(() => {
    if (!written) {
      countToggle(id, -1)
      notifyBotFolders()
    }
    void mirrorFolders()
  })
}

function displayedFolderPath(folders: readonly BotFolder[], entryId: string): BotFolder[] {
  if (isBotPin(entryId)) {
    return []
  }
  const path = botFolderPath(indexBotFolders(folders).byKey, entryId)
  const pin = path.findIndex(({ id }) => isBotPin(botFolderKey(id)))
  return pin === -1 ? path : path.slice(0, pin + 1)
}

type FolderReveal = {
  readonly ids: ReadonlySet<string>
  readonly current: () => boolean
  readonly done: Promise<void>
}
const pendingReveals = new Set<FolderReveal>()

export function pendingBotFolderReveal(id: string): Promise<void> | undefined {
  for (const reveal of pendingReveals) {
    if (reveal.ids.has(id) && reveal.current()) {
      return reveal.done
    }
  }
  return undefined
}

export function startBotFolderReveal(
  entryId: string,
  current: () => boolean
): (found: boolean) => void {
  if (isSecondaryAppWindow()) {
    return () => {}
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  const ids = new Set(displayedFolderPath(readBotFolders(), entryId).map(({ id }) => id))
  const reveal = { ids, current, done: promise }
  pendingReveals.add(reveal)
  return (found) => {
    if (!pendingReveals.delete(reveal)) {
      return
    }
    if (found) {
      for (const { id } of displayedFolderPath(readBotFolders(), entryId)) {
        advanceBotFolderFoldRevision(id)
      }
      if (inheritedFolds) {
        void mirrorFolders()
      }
    }
    resolve()
  }
}

export function unfoldBotFolder(entryId: string, current: () => boolean): boolean {
  const original = displayedFolderPath(read().layout.folders, entryId)
  if (isSecondaryAppWindow()) {
    const { collapsedGroups } = useAppStore.getState()
    const path = new Set(original.map(({ id }) => botFolderFoldKey(id)))
    const open = new Set([...collapsedGroups].filter((key) => !path.has(key)))
    if (open.size === collapsedGroups.size || !current()) {
      return false
    }
    appStoreActions.setCollapsedGroups(open)
    return true
  }
  const listed = isBotPin(entryId) || original.some(({ id }) => isBotPin(botFolderKey(id)))
  const opensPins =
    readBotPins().folded && listed && current() && saveBotPins(() => ({ folded: false }))
  if (!original.some((folder) => folder.folded)) {
    return opensPins
  }
  void saveFolders((layout) => {
    const path = displayedFolderPath(layout.folders, entryId)
    return current() &&
      path.length === original.length &&
      path.every((folder, index) => folder.id === original[index]?.id)
      ? unfoldBotFolders(layout, path)
      : layout
  })
  return true
}
