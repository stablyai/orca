import { performance } from 'node:perf_hooks'
import { stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../../filesystem/directory-entry-watch'
import {
  agyLoginHome,
  agyLoginStores,
  publishAgyLoginStoreChange,
  readAgyLoginStoreSnapshot,
  reconcileInAppAgyDirectLogin,
  resolveEffectiveDirectLoginSnapshot,
  type AgyLoginStore,
  type AgyLoginStoreSnapshot
} from './agy-login-store-snapshot'
import * as unifiedFlag from '../credentials/agy-unified-flag-watch'

const SETTLE_MS = 500
const REWATCH_MS = 1000
const MAX_REWATCH_MS = 60_000
// Every app's passwords share the login keychain, so its writes are read at most this often.
const KEYCHAIN_READ_MS = 3000

let loginRevision = 0
// By store folder. A folder agy hasn't created yet is waited for from its nearest existing parent.
const watchers = new Map<string, DirectoryEntryWatch>()
// Failed watches in a row, by store folder: a host that can't watch it is retried less often.
const failedWatches = new Map<string, number>()
// The generation each folder's watch is being set up for.
const attaching = new Map<string, number>()
// What each store held when last read; a write that leaves agy's login as it was is ignored.
const seen = new Map<string, AgyLoginStoreSnapshot>()
let activeStores: AgyLoginStore[] = []
// Stores to check once changes settle, by folder.
const pending = new Map<string, AgyLoginStore>()
let settle: ReturnType<typeof setTimeout> | null = null
// When a change last read the keychain, by a clock that never goes back.
let keychainReadAt: number | null = null
const followers = new Set<(loginRevision: number) => void>()
// Keeps quiet watches a while after the last follower leaves, so following again soon registers none.
let linger: ReturnType<typeof setTimeout> | null = null
// Moves when watching stops, so checks begun before then publish nothing.
let generation = 0
let generationAbort: AbortController | null = null
const MAX_PENDING_SWITCH_RETRIES = 3
const pendingSwitchRetries = new Map<string, number>()

/** Counts the changes seen to agy's stored login since Orca started. */
export const agyLoginRevision = (): number => loginRevision

// Checks run one after another, so a slow read can't record an older state over a newer one; a
// change while one runs leaves one more to follow it.
let checking = false
let checkAgain = false

function check(): void {
  // Nobody follows once the last follower left mid-check: nothing is read for no one.
  if (checking || followers.size === 0) {
    checkAgain = checking
    return
  }
  checking = true
  void publishChanges().finally(() => {
    checking = false
    if (checkAgain) {
      checkAgain = false
      check()
    }
  })
}

const safeLoginTarget = (): { home: string; stores: AgyLoginStore[] } => {
  try {
    const home = agyLoginHome()
    return { home, stores: agyLoginStores(home) }
  } catch {
    return { home: '', stores: [] }
  }
}

/** Synchronizes watched store snapshots and the unified flag's slot after an explicit in-app
 *  sign-in so the watcher does not report the same write a second time, and reconciles the
 *  direct-login baseline once. */
export async function reconcileAgyLoginWatchAfterInAppSignIn(): Promise<boolean> {
  await unifiedFlag.syncAgyUnifiedFlagSlot(safeLoginTarget().home)
  // A lingering watch stops rather than keep what it read before the sign-in.
  return reconcileInAppAgyDirectLogin((snapshots) =>
    linger
      ? stopWatching()
      : snapshots.forEach((snapshot, dir) => seen.has(dir) && seen.set(dir, snapshot))
  )
}

async function publishChanges(): Promise<void> {
  const at = generation
  const beforeEpoch = unifiedFlag.agyUnifiedSlotEpoch()
  // A flag an in-app sign-in moved is that sign-in's to count; nothing is read until it lets go.
  const slotMove = await unifiedFlag.readAgyUnifiedFlagChange()
  if (at !== generation || slotMove === 'deferred') {
    return
  }
  const checkEpoch = slotMove ? slotMove.epoch : beforeEpoch
  const isCurrent = () => at === generation && unifiedFlag.agyUnifiedSlotEpoch() === checkEpoch
  if (!isCurrent()) {
    return
  }
  // Refresh every store on a slot move so macOS never mixes a new-slot keychain read with an old-slot file read.
  const stores = slotMove ? activeStores : [...pending.values()]
  pending.clear()
  let moved = false
  const unsettled: AgyLoginStore[] = []
  for (const store of stores) {
    keychainReadAt = store.keychain ? performance.now() : keychainReadAt
    const next = await readAgyLoginStoreSnapshot(store, { signal: generationAbort?.signal })
    if (!isCurrent()) {
      return
    }
    if (next.pending) {
      if (slotMove) {
        seen.set(store.dir, next)
      }
      const retries = pendingSwitchRetries.get(store.dir) ?? 0
      if (retries < MAX_PENDING_SWITCH_RETRIES) {
        pendingSwitchRetries.set(store.dir, retries + 1)
        unsettled.push(store)
      }
      continue
    }
    pendingSwitchRetries.delete(store.dir)
    const last = seen.get(store.dir)
    // A read within agy's write second can't rule out a second write that kept the attributes,
    // so it, and the read after it, count as changes.
    moved ||= next.uncertain || last?.uncertain === true || last?.contents !== next.contents
    seen.set(store.dir, next)
    if (next.uncertain) {
      unsettled.push(store)
    }
  }
  // The read after an unsettled one is taken once agy's write settles, not left to the next write
  // by any app, which would count as a change hours later.
  unsettled.forEach(changed)
  // A moved desktop flag switches agy's keyring item, which the Linux keyring and Windows
  // Credential Manager show in no watched store, so the item it selects is read once.
  const effectiveNow = () => resolveEffectiveDirectLoginSnapshot(activeStores, seen)
  const slotLogin = await slotMove?.confirm(effectiveNow(), generationAbort?.signal)
  if (
    !(slotMove && !slotLogin) &&
    isCurrent() &&
    (moved || slotLogin) &&
    (await publishAgyLoginStoreChange(effectiveNow(), isCurrent, { slotLogin }))
  ) {
    loginRevision += 1
    followers.forEach((follower) => follower(loginRevision))
  }
}

function changed(store: AgyLoginStore): void {
  if (followers.size === 0) {
    // What a lingering watch read is stale now: the next follow reads afresh.
    return linger ? stopWatching() : undefined
  }
  pending.set(store.dir, store)
  clearTimeout(settle ?? undefined)
  const keychain = [...pending.values()].some((pended) => pended.keychain)
  const wait =
    keychain && keychainReadAt !== null
      ? Math.max(SETTLE_MS, keychainReadAt + KEYCHAIN_READ_MS - performance.now())
      : SETTLE_MS
  settle = setTimeout(() => {
    settle = null
    check()
  }, wait)
  settle.unref?.()
}

/** Watches `dir` for its `files`, or, until agy creates `dir`, the nearest existing parent for the next
 *  folder on the way down, then moves down as each appears. */
async function attach(store: AgyLoginStore, home: string): Promise<void> {
  const { dir } = store
  const at = generation
  attaching.set(dir, at)
  try {
    let target = dir
    // The home folder itself is never watched: every write in it would wake the watch. Until agy
    // makes its folder there, its first login shows on a sign-in's own re-read, Refresh or reopen.
    const homeDir = resolve(home)
    while (resolve(target) !== homeDir && dirname(target) !== target) {
      // Read before watching: a folder replaced after this read is caught by its next event.
      const folder = await stat(target).catch(() => null)
      if (at !== generation) {
        return
      }
      if (folder) {
        const watcher = watchFolder(store, home, target)
        watchers.set(dir, watcher)
        await watcher.ready
        if (target !== dir) {
          // The next folder down may have appeared after the read above, before this watch.
          const next = relative(target, dir).split(sep)[0]
          void stat(join(target, next)).then(
            () => rewatch(store, home, watcher),
            () => {}
          )
        }
        return
      }
      target = dirname(target)
    }
  } finally {
    if (attaching.get(dir) === at) {
      attaching.delete(dir)
    }
  }
}

/** Watches again from the nearest folder that exists, and reads once in case agy wrote its login
 *  meanwhile; nothing when `watcher` no longer watches the store, and a lingering watch just stops. */
function rewatch(store: AgyLoginStore, home: string, watcher: DirectoryEntryWatch): void {
  if (watchers.get(store.dir) !== watcher || linger) {
    return linger ? stopWatching() : undefined
  }
  watcher.close()
  watchers.delete(store.dir)
  const at = generation
  void attach(store, home).then(() => at === generation && changed(store))
}

function watchFolder(store: AgyLoginStore, home: string, target: string): DirectoryEntryWatch {
  const { dir, files } = store
  // The entries under `target` that lead to the store: its own files once `target` is `dir`.
  const next = target === dir ? files : [relative(target, dir).split(sep)[0]]
  const watcher = watchDirectoryEntries(
    target,
    next,
    () => {
      failedWatches.delete(dir)
      if (target === dir) {
        changed(store)
      } else {
        // A folder on the way to the store appeared: watch from it, and read once in case agy wrote
        // its login meanwhile.
        rewatch(store, home, watcher)
      }
    },
    // The watched folder was removed or can't be watched: watch again shortly from what exists, or
    // stop, if lingering, rather than register for nobody.
    () => {
      if (watchers.get(dir) !== watcher || linger) {
        return linger ? stopWatching() : undefined
      }
      watchers.delete(dir)
      const failures = (failedWatches.get(dir) ?? 0) + 1
      failedWatches.set(dir, failures)
      const at = generation
      setTimeout(
        () => {
          if (at === generation && !watchers.has(dir) && attaching.get(dir) !== generation) {
            void attach(store, home).then(() => at === generation && changed(store))
          }
        },
        Math.min(REWATCH_MS * 2 ** (failures - 1), MAX_REWATCH_MS)
      ).unref?.()
    }
  )
  return watcher
}

// Settles once the current watches are set up and each store's contents read, after which any
// change to agy's login is seen.
let watching: Promise<void> = Promise.resolve()
// The setup that settled last: a release before the current one settles stops rather than lingers.
let settled = watching

function stopWatching(): void {
  ;[settle, linger].forEach((timer) => clearTimeout(timer ?? undefined))
  linger = null
  generation += 1
  generationAbort?.abort()
  generationAbort = null
  watchers.forEach((watcher) => watcher.close())
  unifiedFlag.releaseAgyUnifiedFlagWatch()
  ;[watchers, failedWatches, seen, pendingSwitchRetries, pending].forEach((map) => map.clear())
  ;[activeStores, keychainReadAt, settle, watching] = [[], null, null, Promise.resolve()]
}

// Nothing reads now or soon: no check runs, no change waits to be read, no watch is set up again.
const idle = (): boolean => !checking && !settle && !pending.size && !attaching.size
// Lingers only when idle with setup done and every store watched, so a lingering watch never reads
// or registers.
const quiet = (): boolean => idle() && settled === watching && watchers.size === activeStores.length

/** Calls `follower` with a new revision each time agy's stored login changes, watching every store
 *  not watched yet. `ready` settles once a change would be seen; `release` stops watching once the
 *  last follower leaves, or `lingerMs` later if nothing changes and nobody follows by then. */
export function followAgyLoginChanges(
  follower: (loginRevision: number) => void,
  lingerMs = 0
): {
  ready: Promise<void>
  release: () => void
} {
  followers.add(follower)
  clearTimeout(linger ?? undefined)
  linger = null
  const { home, stores } = safeLoginTarget()
  generationAbort ??= new AbortController()
  const at = generation
  const signal = generationAbort.signal
  activeStores = stores
  const flagWatch = unifiedFlag.attachAgyUnifiedFlagWatch(home, () => stores.forEach(changed))
  const setups = [watching, flagWatch]
  const newlyAttached = new Set<string>()
  for (const store of stores) {
    if (!watchers.has(store.dir) && attaching.get(store.dir) !== generation) {
      newlyAttached.add(store.dir)
      // Read once both watches are live, so a write or flag move in between is in the read or a watch.
      setups.push(
        Promise.all([attach(store, home), flagWatch]).then(async () => {
          const contents = at === generation && (await readAgyLoginStoreSnapshot(store, { signal }))
          if (contents && at === generation && !seen.has(store.dir)) {
            seen.set(store.dir, contents)
          }
        })
      )
    }
  }
  const setUp = (watching = Promise.all(setups).then(async () => {
    if (at !== generation) {
      return
    }
    // Reconcile once initial snapshots settle so a switch that happened before the watcher
    // attached (e.g. before a quota cut landed or while a chat was closed) is not lost, without
    // flipping an unchanged `signedOut` status to `unknown` on mere attach (e.g. opening Settings).
    const effective = resolveEffectiveDirectLoginSnapshot(activeStores, seen)
    await publishAgyLoginStoreChange(effective, () => at === generation, { notifySignedOut: false })
    if (at !== generation) {
      return
    }
    const retryable = (store: AgyLoginStore) =>
      newlyAttached.has(store.dir) &&
      seen.get(store.dir)?.pending &&
      (pendingSwitchRetries.get(store.dir) ?? 0) < MAX_PENDING_SWITCH_RETRIES
    activeStores.filter(retryable).forEach(changed)
  }))
  // Registered before any caller awaits `ready`, so it has run by the time a release follows it;
  // a failed setup never counts as settled.
  void setUp.then(() => (settled = setUp)).catch(() => {})
  let released = false
  return {
    ready: watching,
    release: () => {
      if (released) {
        return
      }
      released = true
      followers.delete(follower)
      if (followers.size > 0) {
        return
      }
      if (lingerMs === 0 || !quiet() || unifiedFlag.agyUnifiedFlagLost()) {
        return stopWatching()
      }
      linger = setTimeout(stopWatching, lingerMs)
      linger.unref?.()
    }
  }
}
