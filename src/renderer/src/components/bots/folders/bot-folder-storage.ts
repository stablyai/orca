import type { WindowFolds } from '#shared/window-ownership/window-claims'
import { committedTransaction, indexedDbConnection } from '@/app-shell/storage/indexeddb-connection'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { botFolderFoldKey, botFolderMirrorOf } from '#shared/bots/folders/bot-folder-mirror'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import { unfoldBotFolders } from './bot-folder-unfold'
import { clearSettlements } from './bot-folder-settlement'
import {
  type ArrivingFolds,
  finishFolderClick,
  savedClicks,
  withFoldHistory,
  sendFolderReversals,
  startFolderClick
} from './bot-folder-clicks'
import {
  receivingBotFolderOrigins,
  retainBotFolderFolds,
  shareBotFolderFolds,
  stopReceivingBotFolds,
  withdrawBotFolderHandoff
} from './bot-folder-handoff'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  decodeFolderLayout,
  serializeFolderLayout,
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

const unavailable = { ...empty, layout: { ...empty.layout } }
function read(): Snapshot {
  try {
    return current()
  } catch {
    return unavailable
  }
}

type FoldTarget = ReturnType<typeof startFolderClick>
let pendingToggles = new Map<string, FoldTarget>()
const readPendingToggles = () => pendingToggles
export const hasPendingBotFolderToggle = (id: string): boolean => pendingToggles.has(id)

type InheritedFolds = (folders: readonly BotFolder[]) => ReadonlyMap<string, boolean>
let inheritedFolds: InheritedFolds | undefined

function withPendingFolds(
  layout: FolderLayout,
  toggles: ReadonlyMap<string, FoldTarget>
): FolderLayout {
  if (!toggles.size) {
    return layout
  }
  return {
    ...layout,
    folders: layout.folders.map((folder) => {
      const folded = toggles.get(folder.id)?.folded ?? folder.folded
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

// The main window owns the phone mirror even when only a pop-out has Bots mounted.
export function installBotFolderMirror(): () => void {
  if (!isMainWindow() || isWebClientLocation()) {
    return subscribeToNothing()
  }
  void mirrorFolders()
  const stop = subscribeBotFolders((previous) => {
    if (previous !== undefined) {
      void mirrorFolders()
    }
  })
  return () => {
    stop()
    clearSettlements()
  }
}

let published: string | undefined
let publishing = false
let refresh = false
let confirmedLayout: string | null | undefined
let failedMirrorAt: number | undefined
async function mirrorFolders(layout?: FolderLayout): Promise<void> {
  const snapshot = read()
  layout ??= snapshot.layout
  const set = window.api?.ui?.set
  if (!set || layout === unavailable.layout || !isMainWindow() || isWebClientLocation()) {
    return
  }
  const botSidebarFolders = botFolderMirrorOf(layout)
  const { folders } = layout
  const pending = shareBotFolderFolds(folders, pendingToggles, inheritedFolds?.(folders))
  for (const folder of botSidebarFolders.folders) {
    const target = pending.get(folder.id)
    if (target !== undefined) {
      folder.handoffFolded = target
    }
  }
  const signature = JSON.stringify(botSidebarFolders)
  // Share handoffs immediately, but never let a slower native write overtake a newer one.
  if (publishing) {
    refresh = true
    return
  }
  if (signature === published) {
    return
  }
  publishing = true
  try {
    sendFolderReversals(botSidebarFolders.folders, pendingToggles)
    await set({ botSidebarFolders })
    published = signature
    confirmedLayout = snapshot.raw
  } catch {
    published = undefined
    // A rejected preview of a confirmed layout isn't a failed save. Retain actual failures across retries.
    if (snapshot.layout === layout && snapshot.raw !== confirmedLayout) {
      failedMirrorAt = savedClicks(snapshot.raw).at(-1)?.[1]
    }
  }
  publishing = false
  if (refresh) {
    refresh = false
    void mirrorFolders()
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
        const layout = withFoldHistory(snapshot.raw, snapshot.layout, snapshot.layout)
        localStorage.setItem(key, serializeFolderLayout(layout))
        notifyBotFolders(snapshot.raw)
        return true
      })
    }
    void mirrorFolders(snapshot.layout)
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

export function saveFolders(
  edit: (layout: FolderLayout) => FolderLayout,
  {
    recoverOnCreate = false,
    offerRetry = false,
    foldedAt,
    onWrite
  }: {
    recoverOnCreate?: boolean
    offerRetry?: boolean
    foldedAt?: number | ArrivingFolds
    onWrite?: () => void
  } = {}
): Promise<boolean> {
  let queued = false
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
    const edited = edit(before)
    if (edited === before) {
      return false
    }
    const next = withFoldHistory(
      raw,
      before,
      edited,
      foldedAt,
      undefined,
      queued || publishing,
      // A later save can overtake a publication that never settles.
      failedMirrorAt ?? (publishing && raw !== confirmedLayout ? 'pending' : undefined)
    )
    if (next.folders.length || next.loose.length) {
      localStorage.setItem(key, serializeFolderLayout(next))
    } else {
      localStorage.removeItem(key)
    }
    failedMirrorAt = undefined
    onWrite?.()
    if (typeof foldedAt !== 'number' && next.recentFolds?.length) {
      retainBotFolderFolds(next)
    }
    notifyBotFolders(raw)
    return true
  }
  const result = withFolderLock(commit, offerRetry)
  if (typeof foldedAt === 'number' && navigator.locks?.query) {
    // Observe contention without releasing the request or changing the write order.
    void navigator.locks
      .query()
      .then(({ pending }) => {
        queued = pending?.some((lock) => lock.name === key) ?? false
      })
      .catch(() => {})
  }
  return result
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

export const readBotFolders = (): readonly BotFolder[] => read().layout.folders

export function foldsBeforeLaterClicks(
  transfer: string | undefined,
  source?: WindowFolds
): Map<string, boolean> {
  const moved = Number(transfer?.split(':')[2])
  const earlier = new Map<string, boolean>()
  if (Number.isFinite(moved)) {
    // Only use the move's committed sample between this folder's retained runs.
    let sampled: Map<string, boolean> | undefined
    let groups: Set<string> | undefined
    const changes = savedClicks(read().raw, (id, start, end) => {
      if (source && start <= moved && moved < end) {
        sampled ??= new Map(source.savedBotFolderFolds)
        groups ??= new Set(source.collapsedGroups)
        earlier.set(id, sampled.get(id) ?? groups.has(botFolderFoldKey(id)))
      }
    })
    for (const [id, clickedAt, before] of changes) {
      if (clickedAt > moved && !earlier.has(id)) {
        earlier.set(id, before)
      }
    }
  }
  return earlier
}

const foldRevisions = new Map<string, number>()
export const readBotFolderFoldRevision = (id: string): number => foldRevisions.get(id) ?? 0

function advanceBotFolderFoldRevision(id: string): void {
  foldRevisions.set(id, readBotFolderFoldRevision(id) + 1)
  withdrawBotFolderHandoff(id)
}

export function cancelPendingBotFolderToggle(id: string, at?: number): void {
  const target = pendingToggles.get(id)
  if (target) {
    // Earlier moves still settle with this queue's result.
    target.queue.canceledAt = at ?? performance.timeOrigin + performance.now()
    pendingToggles = new Map(pendingToggles)
    pendingToggles.delete(id)
    notifyBotFolders()
  }
}

/** Main's fold is part of the shared layout; every other window folds for itself. */
export function toggleBotFolder({ id, folded }: BotFolder): void {
  if (isSecondaryAppWindow()) {
    stopReceivingBotFolds(id)
    appStoreActions.toggleCollapsedGroup(botFolderFoldKey(id), receivingBotFolderOrigins())
    return
  }
  // An earlier arrival may change the saved fold before this click gets the lock.
  const previous = pendingToggles.get(id)
  const { layout, raw } = read()
  const target = startFolderClick(id, folded, layout.folders, previous, raw)
  const clearTarget = (): boolean => {
    if (pendingToggles.get(id) !== target) {
      return false
    }
    pendingToggles = new Map(pendingToggles)
    return pendingToggles.delete(id)
  }
  const edit = (layout: FolderLayout) => {
    const current = layout.folders.find((folder) => folder.id === id)
    if (!current || pendingToggles.get(id)?.queue !== target.queue) {
      return layout
    }
    return {
      ...layout,
      folders: layout.folders.map((folder) =>
        folder.id === id ? { ...folder, folded: target.folded } : folder
      )
    }
  }
  // Saving waits for a lock; a move started right after this click must already find the fold.
  pendingToggles = new Map(pendingToggles).set(id, target)
  void mirrorFolders()
  notifyBotFolders()
  void saveFolders(edit, {
    foldedAt: target.clickedAt,
    onWrite: () => {
      finishFolderClick(target, target.folded)
      clearTarget()
      advanceBotFolderFoldRevision(id)
    }
  }).then((saved) => {
    if (!saved) {
      finishFolderClick(
        target,
        readBotFolders().find((folder) => folder.id === id)?.folded ?? folded
      )
      if (clearTarget()) {
        notifyBotFolders()
      }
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

export function readBotFolderEntryFolded(entryId: string, folderId: string): boolean | undefined {
  const path = displayedFolderPath(readBotFolders(), entryId)
  if (!path.some(({ id }) => id === folderId)) {
    return undefined
  }
  if (isSecondaryAppWindow()) {
    const { collapsedGroups } = useAppStore.getState()
    return path.some(({ id }) => collapsedGroups.has(botFolderFoldKey(id)))
  }
  return path.some(({ id, folded }) => pendingToggles.get(id)?.folded ?? folded)
}

export function unfoldBotFolder(
  entryId: string,
  current: () => boolean,
  expectedFolder?: { id: string; onFailure: () => void }
): boolean {
  const original = displayedFolderPath(readBotFolders(), entryId)
  if (!current() || (expectedFolder && !original.some(({ id }) => id === expectedFolder.id))) {
    expectedFolder?.onFailure()
    return false
  }
  if (isSecondaryAppWindow()) {
    const { collapsedGroups } = useAppStore.getState()
    const receiving = receivingBotFolderOrigins().length
    original.forEach(({ id }) => stopReceivingBotFolds(id))
    const origins = receivingBotFolderOrigins()
    const path = new Set(original.map(({ id }) => botFolderFoldKey(id)))
    const open = new Set([...collapsedGroups].filter((key) => !path.has(key)))
    const changed = open.size !== collapsedGroups.size
    if (changed || receiving !== origins.length) {
      appStoreActions.setCollapsedGroups(open, origins)
    }
    return changed
  }
  const listed = isBotPin(entryId) || original.some(({ id }) => isBotPin(botFolderKey(id)))
  const opensPins = readBotPins().folded && listed && saveBotPins(() => ({ folded: false }))
  if (!original.some(({ id, folded }) => folded || pendingToggles.get(id)?.folded)) {
    return opensPins
  }
  let invalidated = false
  void saveFolders((layout) => {
    const path = displayedFolderPath(layout.folders, entryId)
    if (
      !current() ||
      path.length !== original.length ||
      path.some(({ id }, index) => id !== original[index]?.id)
    ) {
      invalidated = true
      expectedFolder?.onFailure()
      return layout
    }
    return unfoldBotFolders(layout, path)
  }).then((saved) => {
    if (
      !saved &&
      !invalidated &&
      expectedFolder &&
      readBotFolderEntryFolded(entryId, expectedFolder.id) !== false
    ) {
      expectedFolder.onFailure()
    }
  })
  return true
}
