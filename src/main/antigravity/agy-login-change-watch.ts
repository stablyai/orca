import { watch, type FSWatcher } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { watchedDirectoryDeletionCheck } from '../../shared/file-watch/windows-deleted-directory-watch'
import { getAntigravityWindowsHome } from './native-windows-credentials'
import { readAntigravityMacOSCredentialRevision } from './native-macos-credentials'
import { forcesAntigravityFileStore } from './native-file-credentials'
import { lastAntigravityAgySignedOut, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'

const SETTLE_MS = 500
const REWATCH_MS = 1000
// Every app's passwords share the login keychain, so its writes are read at most this often.
const KEYCHAIN_READ_MS = 3000
const UNSETTLED_MS = 1000

let loginRevision = 0
// By store folder. A folder agy hasn't created yet is waited for from its nearest existing parent.
const watchers = new Map<string, FSWatcher>()
// The generation each folder's watch is being set up for.
const attaching = new Map<string, number>()
// What each store held when last read; a write that leaves agy's login as it was is ignored.
const seen = new Map<string, { contents: string; uncertain: boolean }>()
// Stores to check once changes settle, by folder.
const pending = new Map<string, AgyLoginStore>()
let settle: ReturnType<typeof setTimeout> | null = null
// When a change last read the keychain, by a clock that never goes back.
let keychainReadAt: number | null = null
const followers = new Set<(loginRevision: number) => void>()
// Moves when the last follower leaves, so checks begun before then publish nothing.
let generation = 0

type AgyLoginStore = { dir: string; file: string; keychain: boolean }

/** Counts the changes seen to agy's stored login since Orca started. */
export function agyLoginRevision(): number {
  return loginRevision
}

/** Where agy keeps its login: its token file everywhere, and on macOS the login keychain, whose
 *  database is rewritten when agy stores a new login. The Linux keyring and Windows Credential
 *  Manager have no file to watch, so those hosts re-read on Refresh, a sign-in or a reopen. */
function agyLoginHome(): string {
  return process.platform === 'win32'
    ? getAntigravityWindowsHome(process.env)
    : getAppEnvironment().getPath('home')
}

function agyLoginStores(home: string): AgyLoginStore[] {
  const stores = [
    {
      dir: join(home, '.gemini', 'antigravity-cli'),
      file: 'antigravity-oauth-token',
      keychain: false
    }
  ]
  // On an SSH or WSL host agy keeps its login in the file only.
  if (process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)) {
    stores.push({
      dir: join(home, 'Library', 'Keychains'),
      file: 'login.keychain-db',
      keychain: true
    })
  }
  return stores
}

/** The login keychain holds every app's passwords, so only agy's item, read by its attributes
 *  (no access dialog), says whether agy's login changed. `uncertain`: agy wrote it within the
 *  last second, when another write would keep the same attributes, so the read counts as a change. */
async function storeContents(
  store: AgyLoginStore
): Promise<{ contents: string; uncertain: boolean }> {
  if (store.keychain) {
    const revision = await readAntigravityMacOSCredentialRevision().catch(() => undefined)
    return revision === undefined
      ? { contents: 'unreadable', uncertain: false }
      : revision === null
        ? { contents: 'none', uncertain: false }
        : {
            contents: revision.fingerprint,
            // Only within agy's write second: an item whose time can't be read, or that is dated
            // ahead of this clock, would otherwise never settle.
            uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS
          }
  }
  const file = await stat(join(store.dir, store.file)).catch(() => null)
  return { contents: file ? `${file.ino}:${file.size}:${file.mtimeMs}` : 'none', uncertain: false }
}

// Checks run one after another, so a slow read can't record an older state over a newer one; a
// change while one runs leaves one more to follow it.
let checking = false
let checkAgain = false

function check(): void {
  if (checking) {
    checkAgain = true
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

async function publishChanges(): Promise<void> {
  const at = generation
  const stores = [...pending.values()]
  pending.clear()
  let moved = false
  const unsettled: AgyLoginStore[] = []
  for (const store of stores) {
    if (store.keychain) {
      keychainReadAt = performance.now()
    }
    const next = await storeContents(store)
    if (at !== generation) {
      return
    }
    const last = seen.get(store.dir)
    // A read within agy's write second can't rule out a second write that kept the attributes,
    // so it, and the read after it, count as changes.
    if (next.uncertain || last?.uncertain || last?.contents !== next.contents) {
      moved = true
    }
    seen.set(store.dir, next)
    if (next.uncertain) {
      unsettled.push(store)
    }
  }
  // The read after an unsettled one is taken once agy's write settles, not left to the next write
  // by any app, which would count as a change hours later.
  for (const store of unsettled) {
    changed(store)
  }
  if (moved) {
    // A cached signed-out answer would keep the rows saying Expired for minutes after a terminal
    // sign-in; a signed-in one is asked again on its usual schedule, not on every token refresh.
    if (lastAntigravityAgySignedOut()) {
      noteAgyLoginChanged()
      forgetAntigravityHostAcpChecks()
      agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
      const currentSignIn = antigravityChatSignIn.get().value
      if (currentSignIn.auth === 'signedOut') {
        antigravityChatSignIn.set({ ...currentSignIn, auth: 'unknown' })
      }
    }
    loginRevision += 1
    for (const follower of followers) {
      follower(loginRevision)
    }
  }
}

function changed(store: AgyLoginStore): void {
  if (followers.size === 0) {
    return
  }
  pending.set(store.dir, store)
  if (settle) {
    clearTimeout(settle)
  }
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

/** Watches `dir` for `file`, or, until agy creates `dir`, the nearest existing parent for the next
 *  folder on the way down, then moves down as each appears. */
async function attach(store: AgyLoginStore, home: string): Promise<void> {
  const { dir } = store
  const at = generation
  attaching.set(dir, at)
  try {
    let target = dir
    // A folder that exists but can't be watched (its permissions, say) is watched from above, and
    // not tried again until its parent reports a change in it.
    let unwatchable = false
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
        const watcher = watchFolder(store, home, target, folder.ino)
        if (watcher && watcher !== 'gone') {
          watchers.set(dir, watcher)
          if (target !== dir && !unwatchable) {
            // The next folder down may have appeared after the read above, before this watch.
            const next = relative(target, dir).split(sep)[0]
            void stat(join(target, next)).then(
              () => rewatch(store, home, watcher),
              () => {}
            )
          }
          return
        }
        unwatchable ||= watcher === null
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
 *  meanwhile; nothing when `watcher` no longer watches the store. */
function rewatch(store: AgyLoginStore, home: string, watcher: FSWatcher): void {
  if (watchers.get(store.dir) !== watcher) {
    return
  }
  watcher.close()
  watchers.delete(store.dir)
  void attach(store, home)
  changed(store)
}

function watchFolder(
  store: AgyLoginStore,
  home: string,
  target: string,
  folder: number
): FSWatcher | 'gone' | null {
  const { dir, file } = store
  // The entry under `target` that leads to the store: the store file itself once `target` is `dir`.
  const next = target === dir ? file : relative(target, dir).split(sep)[0]
  let watcher: FSWatcher
  // A folder on the way to the store appeared, or the watched folder was removed or replaced: watch
  // from the nearest folder that exists, and read once in case agy wrote its login meanwhile.
  const moveOn = () => rewatch(store, home, watcher)
  // Older Windows libuv reports the watched folder's removal by its full path, not its name.
  const deleted = watchedDirectoryDeletionCheck(target)
  try {
    watcher = watch(target, { persistent: false }, (event, name) => {
      if (deleted(event, name ? name.toString() : null)) {
        moveOn()
        return
      }
      const toStore = !name || name.toString() === next
      if (toStore) {
        if (target === dir) {
          changed(store)
        } else {
          moveOn()
          return
        }
      }
      // The watched folder itself removed or replaced; agy's own files coming and going say nothing.
      if (event === 'rename' && (!name || name.toString() === basename(target))) {
        void stat(target).then(
          (now) => now.ino !== folder && moveOn(),
          () => moveOn()
        )
      }
    })
  } catch (error) {
    // Removed since it was read, rather than unwatchable.
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'gone' : null
  }
  // Windows reports a removed folder as a watch error: watch again shortly.
  watcher.on('error', () => {
    watcher.close()
    if (watchers.get(dir) !== watcher) {
      return
    }
    watchers.delete(dir)
    const at = generation
    setTimeout(() => {
      if (at === generation && !watchers.has(dir) && attaching.get(dir) !== generation) {
        void attach(store, home)
        changed(store)
      }
    }, REWATCH_MS).unref?.()
  })
  return watcher
}

// Settles once the current watches are set up and each store's contents read, after which any
// change to agy's login is seen.
let watching: Promise<void> = Promise.resolve()

/** Calls `follower` with a new revision each time agy's stored login changes, watching every store
 *  not watched yet. `ready` settles once a change would be seen; `release` stops watching once the
 *  last follower leaves. */
export function followAgyLoginChanges(follower: (loginRevision: number) => void): {
  ready: Promise<void>
  release: () => void
} {
  followers.add(follower)
  let stores: AgyLoginStore[] = []
  let home = ''
  try {
    home = agyLoginHome()
    stores = agyLoginStores(home)
  } catch {
    // Nothing to watch on this host.
  }
  const at = generation
  const setups: Promise<void>[] = [watching]
  for (const store of stores) {
    if (!watchers.has(store.dir) && attaching.get(store.dir) !== generation) {
      setups.push(attach(store, home))
      setups.push(
        storeContents(store).then((contents) => {
          if (at === generation && !seen.has(store.dir)) {
            seen.set(store.dir, contents)
          }
        })
      )
    }
  }
  watching = Promise.all(setups).then(() => {})
  let released = false
  const ready = watching
  return {
    ready,
    release: () => {
      if (released) {
        return
      }
      released = true
      followers.delete(follower)
      if (followers.size === 0) {
        generation += 1
        for (const watcher of watchers.values()) {
          watcher.close()
        }
        watchers.clear()
        seen.clear()
        pending.clear()
        keychainReadAt = null
        if (settle) {
          clearTimeout(settle)
          settle = null
        }
        watching = Promise.resolve()
      }
    }
  }
}
