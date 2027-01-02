import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'

// Typed text outlives the page: each owner keeps one row, saved after typing settles and at once when emptied.
const SAVE_DEBOUNCE_MS = 250

/** Where a row lives. A failed read leaves the row unloaded; a write answers whether it stuck. */
export type DurableDraftRowBackend = {
  // Only stores that apply writes in call order can start another before the first reply.
  startEarlyWrite?: PageDeviceStore['startEarlyWrite']
  // Set where other pages write the same row, so it is read again before each save and as they leave.
  followOtherPages?: PageDeviceStore['followOtherPages']
  read: () => Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }>
  write: (value: unknown, signal?: AbortSignal) => Promise<boolean>
}

export type DurableDraftRowOwner = {
  // Picked at the first load: the device store when the shell grants it, else the owner's fallback.
  backend: () => DurableDraftRowBackend
  // What the row should hold now; null removes it.
  snapshot: () => unknown
  needsWrite?: () => boolean
  saved?: (unchanged?: boolean) => void
  readFailed?: () => void
  // Hands back what the row held; the owner puts it back only where the input is still untouched.
  restore: (saved: unknown) => void
  // Another page changed the row from `before`: take what it saved wherever this page still holds `before`.
  adopt?: (saved: unknown, before: unknown) => void
}

export type DurableDraftRow = {
  readonly key: string
  readonly state: () => 'pending' | 'loaded'
  readonly readable: () => boolean
  /** Reads the row once per page; later calls wait for every earlier read and write. */
  load: (mode?: 'retry') => Promise<void>
  save: (timing: 'immediate' | 'deferred', edited?: boolean) => void
  tryEarlySave: () => void
  /** Re-read a shared row on reopen only when no local edit is outstanding. */
  refreshIfIdle: () => boolean
  persisted: (value: unknown, allowMemoryOnly?: boolean) => boolean
}

type Row = {
  owner: DurableDraftRowOwner
  backend: DurableDraftRowBackend | null
  // Every read and write of the row runs in order, the load first.
  chain: Promise<void>
  state: 'pending' | 'loaded'
  // After a failed read, no hook or save reads again until then; the text stays in memory meanwhile.
  retryReadAt: number
  // Concurrent writes of the same snapshot need just one acknowledgment.
  latestSnapshot: string | undefined
  // What the store is known to hold: a write that failed is in `latestSnapshot` alone.
  confirmed: string
  // Hashes of saves nobody confirmed. One the store turns out to hold is this page's own, not another's.
  unconfirmed: Set<string>
  // The last read failed, so the row is not written: it could hold another page's text.
  behind: boolean
  // Another page may be writing the row now.
  shared: boolean
  // Called once it no longer is.
  returns: (() => void)[]
  unfollow: (() => void) | undefined
  // The last write didn't land, so the store may still hold what it was replacing.
  writeFailed: boolean
  writeVersion: number
  editedSinceWrite: boolean
  timer: ReturnType<typeof setTimeout> | null
  // A write is queued and not started; it snapshots when it runs, so a second would add nothing.
  writeQueued: boolean
  hidingQueued: boolean
  // Reads and writes queued or running; a row with any is released only once they settle.
  steps: number
  // The one read queued or running, which every load joins.
  loading: Promise<void> | null
  loadingIsRetry: boolean
  // Set when the row's owner closed it; runs when the row is dropped.
  onReleased: (() => void) | null
  handle: DurableDraftRow
}

const rows = new Map<string, Row>()

// One retry per row at most this often, however many hooks open it or saves land.
const READ_RETRY_MS = 10_000

// At most 3 UTF-8 bytes per code unit, gzip barely grows any input, base64 adds a third.
const fitsUnencoded = (json: string) => json.length * 4 + 1024 <= DEVICE_STORE_MAX_VALUE_LENGTH

/** A value past the store's cap is refused and would leave an older value behind, so owners keep none instead. */
export function fitsDeviceStore(value: unknown): boolean {
  if (fitsUnencoded(JSON.stringify(value))) {
    return true
  }
  return encodeDeviceStoreValue(value).length <= DEVICE_STORE_MAX_VALUE_LENGTH
}

// The store refuses keys past 512 characters; a long worktree path or id is hashed instead.
const MAX_KEY_LENGTH = 512

function fnv1a(text: string, seed: number): string {
  let hash = seed
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** A 64-bit fingerprint of `text`, for keys and for telling whether text a draft was typed against changed. */
export function draftTextHash(text: string): string {
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x01000193)}`
}

/** `draft:<namespace>:<worktree or ''>:<id>`, as it is in one computer's store. */
export function draftStoreKey(namespace: string, worktreeId: string, id: string): string {
  const key = `draft:${namespace}:${worktreeId}:${id}`
  if (key.length <= MAX_KEY_LENGTH) {
    return key
  }
  const rest = `${worktreeId}:${id}`
  return `draft:${namespace}:#${draftTextHash(rest)}`
}

/** `<computer>\0<its store's key>`: two computers can hold the same key, so a row is never named by it alone. */
export function durableDraftRowKey(
  hostId: string,
  namespace: string,
  worktreeId: string,
  id: string
): string {
  return `${hostId}\0${draftStoreKey(namespace, worktreeId, id)}`
}

export function splitDraftRowKey(key: string): { hostId: string; storeKey: string } {
  const at = key.indexOf('\0')
  return { hostId: key.slice(0, Math.max(0, at)), storeKey: key.slice(at + 1) }
}

/** The host and remote runtime a worktree lives on, so two hosts' same-named worktrees never share a draft. */
export type WorkspaceDraftScope = { hostId: string; executionHost?: string; worktreeId: string }

export function workspaceDraftRowKey(
  namespace: string,
  scope: WorkspaceDraftScope,
  id: string
): string {
  return durableDraftRowKey(
    scope.hostId,
    namespace,
    scope.worktreeId,
    `${scope.hostId}:${scope.executionHost ?? ''}:${id}`
  )
}

type DeviceStoreDraftOptions = { shrinkOverCap?: (value: unknown) => unknown }

/** `shrinkOverCap`: what to store instead of a value past the store's cap (`null` clears, `undefined` refuses without overwriting), for owners that don't pre-fit. */
export function deviceStoreDraftBackend(
  store: PageDeviceStore,
  key: string,
  options: DeviceStoreDraftOptions = {}
): DurableDraftRowBackend {
  return {
    followOtherPages: store.followOtherPages,
    read: async () => {
      const read = await store.read('draft', [key])
      if (read.status !== 'ok') {
        return { ok: false }
      }
      const raw = read.values[0] ?? null
      const value = raw === null ? null : decodeDeviceStoreValue(raw)
      if (value === undefined) {
        // A value that fails to decode is removed, never shown.
        await store.write('draft', [{ key, value: null }])
        return { ok: true, value: null }
      }
      return { ok: true, value }
    },
    write: async (value, signal) => {
      let kept = value
      let encoded = kept === null ? null : encodeDeviceStoreValue(kept)
      // A value past the cap is refused and would leave an older one behind, so it is shrunk, cleared, or refused.
      while (options.shrinkOverCap && (encoded?.length ?? 0) > DEVICE_STORE_MAX_VALUE_LENGTH) {
        kept = options.shrinkOverCap(kept)
        if (kept === undefined) {
          return false
        }
        encoded = kept === null ? null : encodeDeviceStoreValue(kept)
      }
      return (await store.write('draft', [{ key, value: encoded }], signal)).written
    }
  }
}

// An older shell grants no store; there the row lives only as long as the page.
const MEMORY_BACKEND: DurableDraftRowBackend = {
  read: async () => ({ ok: true, value: null }),
  write: async () => true
}

/** The device store when the shell grants it, else memory only, as before the store existed. */
export function pageDraftRowBackend(
  key: string,
  options: DeviceStoreDraftOptions = {}
): DurableDraftRowBackend {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const store = readPageDeviceStore(hostId)
  return store?.available() ? deviceStoreDraftBackend(store, storeKey, options) : MEMORY_BACKEND
}

function enqueue(row: Row, step: () => Promise<void>): Promise<void> {
  row.steps += 1
  row.chain = row.chain
    .then(step)
    .catch((error: unknown) => {
      console.warn('[draft-rows] a draft could not be saved; it is kept in memory', error)
    })
    .finally(() => {
      row.steps -= 1
      releaseIfIdle(row)
    })
  return row.chain
}

function releaseIfIdle(row: Row): void {
  // A write that didn't land keeps the row, so a cleared draft can't come back from the store.
  if (
    row.onReleased &&
    row.steps === 0 &&
    row.timer === null &&
    !row.writeFailed &&
    rows.get(row.handle.key) === row
  ) {
    const onReleased = row.onReleased
    row.onReleased = null
    row.unfollow?.()
    rows.delete(row.handle.key)
    onReleased()
  }
}

/** Another page may have saved the row since; only what this page changed too stays its own. */
async function adoptOtherPages(row: Row): Promise<void> {
  const tried = [...row.unconfirmed]
  const read = await row.backend?.read()
  row.behind = !read?.ok
  if (!read?.ok) {
    row.owner.readFailed?.()
    return
  }
  const saved = JSON.stringify(read.value ?? null)
  if (saved !== row.confirmed) {
    if (!tried.includes(draftTextHash(saved))) {
      row.owner.adopt?.(read.value ?? null, JSON.parse(row.confirmed))
    }
    row.confirmed = saved
    row.latestSnapshot = saved
  }
  // The store runs calls in order, so every save made before this read has landed or never will.
  tried.forEach((hash) => row.unconfirmed.delete(hash))
}

function followOtherPages(row: Row): void {
  row.unfollow?.()
  row.unfollow = row.backend?.followOtherPages?.((writing) => {
    if (writing && !row.shared) {
      flushPendingDraftRow(row.handle.key)
    }
    row.shared = writing
    // Not joined to a read already on its way, which may be from before the other page's save.
    void enqueue(row, () => load(row))
    if (!writing) {
      flushPendingDraftRow(row.handle.key)
      row.returns.splice(0).forEach((resolve) => resolve())
    }
  })
}

async function load(row: Row, ignoreRetryWait = false): Promise<void> {
  if (row.state === 'loaded' && row.backend?.followOtherPages) {
    return adoptOtherPages(row)
  }
  if (row.state !== 'pending' || (!ignoreRetryWait && Date.now() < row.retryReadAt)) {
    return
  }
  row.backend ??= row.owner.backend()
  const read = await row.backend.read()
  if (!read.ok) {
    // A dropped or refused read is retried later, backend re-picked; until then the text stays in memory.
    row.retryReadAt = Date.now() + READ_RETRY_MS
    row.backend = null
    row.owner.readFailed?.()
    return
  }
  row.state = 'loaded'
  row.latestSnapshot = JSON.stringify(read.value ?? null)
  row.confirmed = row.latestSnapshot
  row.behind = false
  followOtherPages(row)
  if (read.value !== null && read.value !== undefined) {
    row.owner.restore(read.value)
  }
}

async function write(row: Row, claim?: () => AbortSignal): Promise<void> {
  if (row.state !== 'loaded' || !row.backend) {
    // Still unread: save again once a read may be retried, so the text doesn't stay only in memory.
    row.timer ??= setTimeout(() => flush(row), Math.max(0, row.retryReadAt - Date.now()))
    if (row.retryReadAt > 0) {
      row.owner.readFailed?.()
    }
    return
  }
  const value = row.owner.snapshot() ?? null
  const serialized = JSON.stringify(value)
  // Leave expensive retries of oversized drafts to the regular save.
  if (claim && !fitsUnencoded(serialized)) {
    return
  }
  row.editedSinceWrite = false
  const changed = serialized !== row.latestSnapshot || row.owner.needsWrite?.() === true
  if (!changed && !row.writeFailed) {
    row.owner.saved?.(true)
    return
  }
  row.latestSnapshot = serialized
  row.writeFailed = true
  const version = changed ? ++row.writeVersion : row.writeVersion
  const hash = row.backend.followOtherPages ? draftTextHash(serialized) : ''
  if (hash) {
    row.unconfirmed.add(hash)
  }
  if ((await row.backend.write(value, claim?.())) && row.writeVersion === version) {
    row.writeFailed = false
    row.confirmed = serialized
    row.unconfirmed.delete(hash)
    if (!row.editedSinceWrite) {
      row.owner.saved?.()
    }
  }
}

function flush(row: Row, hiding = false): void {
  if (row.timer !== null) {
    clearTimeout(row.timer)
    row.timer = null
  }
  row.hidingQueued ||= hiding
  // Why: a stalled store write would otherwise collect one queued write per typing pause.
  if (row.writeQueued) {
    return
  }
  row.writeQueued = true
  void enqueue(row, async () => {
    const queuedHiding = row.hidingQueued
    row.writeQueued = false
    row.hidingQueued = false
    // Going away may leave no time for a read and its reply before the write.
    if (!queuedHiding || row.state !== 'loaded' || row.behind || row.shared) {
      await load(row, queuedHiding)
    }
    // The other page doesn't read before it saves, so a save beside its own could undo either.
    if (row.behind || (row.shared && !queuedHiding)) {
      row.writeFailed = true
      if (row.behind) {
        row.timer ??= setTimeout(() => flush(row), READ_RETRY_MS)
      }
      return
    }
    await write(row)
  })
}

// The app going to the background may be the last chance before it is killed, so pending or failed saves run then.
function flushPendingOnHide(): void {
  if (document.visibilityState !== 'hidden') {
    return
  }
  for (const key of rows.keys()) {
    flushPendingDraftRow(key)
  }
}

/** Whether this page holds a row other pages write too: what it holds is saved over anything written past it. */
export function holdsSharedDraftRow(key: string): boolean {
  return rows.get(key)?.backend?.followOtherPages !== undefined
}

/** Settles once no other page writes the row and this one has read it; undefined for a row only it writes. */
export function catchUpSharedDraftRow(
  key: string,
  isWanted: () => boolean
): Promise<void> | undefined {
  const row = rows.get(key)
  if (!row?.backend?.followOtherPages) {
    return undefined
  }
  const catchUp = async (): Promise<void> => {
    if (row.shared) {
      await new Promise<void>((resolve) => row.returns.push(resolve))
    }
    await enqueue(row, () => load(row))
    if (row.behind) {
      await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS))
    }
    if ((row.shared || row.behind) && isWanted()) {
      await catchUp()
    }
  }
  return catchUp()
}

export function flushPendingDraftRow(key: string): void {
  const row = rows.get(key)
  if (row && (row.timer !== null || row.writeFailed)) {
    // Possibly the last chance before a kill, so a read waiting to be retried is tried now.
    flush(row, true)
  }
}

let flushOnHideInstalled = false

/** One row per key for the page's life; the first owner to open a key keeps it. */
export function durableDraftRow(key: string, owner: DurableDraftRowOwner): DurableDraftRow {
  const existing = rows.get(key)
  if (existing) {
    return existing.handle
  }
  if (!flushOnHideInstalled && typeof document !== 'undefined') {
    flushOnHideInstalled = true
    document.addEventListener('visibilitychange', flushPendingOnHide)
  }
  const row: Row = {
    owner,
    backend: null,
    chain: Promise.resolve(),
    state: 'pending',
    retryReadAt: 0,
    latestSnapshot: undefined,
    confirmed: 'null',
    unconfirmed: new Set(),
    behind: false,
    shared: false,
    returns: [],
    unfollow: undefined,
    writeFailed: false,
    writeVersion: 0,
    editedSinceWrite: false,
    timer: null,
    writeQueued: false,
    hidingQueued: false,
    steps: 0,
    loading: null,
    loadingIsRetry: false,
    onReleased: null,
    handle: {
      key,
      state: () => row.state,
      readable: () => row.state === 'loaded' && !row.behind,
      // Why join: an editor asks again on every keystroke while a read is stalled. A joining call
      // waits for the queue's tail, so it still settles after writes queued since that read.
      load: (mode) => {
        const retry = mode === 'retry'
        if (
          row.loading &&
          (!retry || row.loadingIsRetry || row.state !== 'pending' || Date.now() >= row.retryReadAt)
        ) {
          return row.chain
        }
        const joined = row.loading !== null
        row.loadingIsRetry = retry
        const loading = enqueue(row, () =>
          joined && row.state !== 'pending' ? Promise.resolve() : load(row, retry)
        ).finally(() => {
          if (row.loading === loading) {
            row.loading = null
            row.loadingIsRetry = false
          }
        })
        row.loading = loading
        return loading
      },
      persisted: (value, allowMemoryOnly = false) =>
        row.state === 'loaded' &&
        (row.backend !== MEMORY_BACKEND || value === null || allowMemoryOnly) &&
        !row.writeFailed &&
        !row.behind &&
        row.latestSnapshot === JSON.stringify(value),
      refreshIfIdle: () => {
        if (
          row.state !== 'loaded' ||
          row.loading ||
          row.steps ||
          row.timer !== null ||
          row.writeFailed ||
          row.backend === MEMORY_BACKEND
        ) {
          return false
        }
        row.state = 'pending'
        row.backend = null
        row.retryReadAt = 0
        return true
      },
      tryEarlySave: () => {
        // An oversized draft can still block a reload without needing another snapshot.
        if (!row.steps && !row.behind && !row.shared && (row.timer !== null || row.writeFailed)) {
          // A lost early reply must not block the scheduled save or next edit.
          row.backend?.startEarlyWrite?.(splitDraftRowKey(key).storeKey, (claim) =>
            write(row, claim)
          )
        }
      },
      save: (timing, edited) => {
        // A late reply still records what landed, but cannot clear a newer edit.
        row.editedSinceWrite ||= edited === true
        if (timing === 'immediate') {
          flush(row)
          return
        }
        row.timer ??= setTimeout(() => flush(row), SAVE_DEBOUNCE_MS)
      }
    }
  }
  rows.set(key, row)
  return row.handle
}

/**
 * Forgets a closed row once nothing is pending, so documents the page has left don't pile up.
 * `onReleased` runs when it goes; opening the key again first keeps it.
 */
export function releaseDurableDraftRow(key: string, onReleased: () => void): void {
  const row = rows.get(key)
  if (!row) {
    onReleased()
    return
  }
  row.onReleased = onReleased
  releaseIfIdle(row)
}

/** Cancels a pending release: the row's owner opened the key again. */
export function keepDurableDraftRow(key: string): void {
  const row = rows.get(key)
  if (row) {
    row.onReleased = null
  }
}

export function resetDurableDraftRowsForTests(): void {
  for (const row of rows.values()) {
    if (row.timer !== null) {
      clearTimeout(row.timer)
    }
  }
  rows.clear()
}
