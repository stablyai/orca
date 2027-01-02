/**
 * A window hydrated before a move's desktop rewrite (or before "Use on this computer again") holds
 * stale state, and every save it makes would write that back. So its saves (session, UI, the unload
 * checkpoint) are held until its next page has loaded, and main reloads it; the new page reads the
 * rewritten state from disk. One path for move and undo.
 *
 * Typed text must survive that reload, so the windows first save and take no more input. That lock
 * always ends within WSL_MOVE_WINDOW_LOCK_LIMIT_MS (counted anew from the commit request): in the
 * reload, or, while a commit's outcome is still unknown, by unlocking; then unsaved editor text is
 * the one thing still saved.
 */

import type {
  WslMoveTypingLockReason,
  WslMoveUnsavedFile,
  WslMoveWindowSave
} from '#shared/wsl-move/wsl-move-typing-lock'
import { unsavedFilesReloadLoses } from '../terminal-state/wsl-move-unsaved-text'

export const WSL_MOVE_WINDOW_LOCK_LIMIT_MS = 20_000

export type WslMoveReloadableWindow = {
  isDestroyed: () => boolean
  reload: () => void
  /** Blocks input, then saves; not `saved` when the window did not answer or could not save. */
  lockAndSave: (reason: WslMoveTypingLockReason) => Promise<WslMoveWindowSave>
  /** The window's unsaved files as they are now, without a lock or a save; none if it is silent. */
  unsavedFiles: (reason: WslMoveTypingLockReason) => Promise<WslMoveUnsavedFile[]>
  unlock: () => void
  /** Lets the next unload past a beforeunload veto; returns its removal. */
  allowUnload: () => () => void
  /** Calls back when the page now shown is replaced or gone; returns its removal. */
  onPageLeft: (listener: () => void) => () => void
  /** Calls back once the next page has loaded or the window is gone; returns its removal. */
  onLoadedOrGone: (listener: () => void) => () => void
}

let held = false
let reloadOwed = false
// Reloads decided but not called yet: until then nobody else may unlock or lift the hold.
let queuedReloads = 0
// The store is newer than a window that saved before it: not even its unsaved text may be saved.
let rewritten = false
// The windows take input, so they may hold text newer than their last locked save.
let typing = true
// After a late rewrite: the pages it locked and checked, less any replaced since. Only they reload.
let checkedPages: ReadonlyMap<WslMoveReloadableWindow, () => void> | null = null
let lockLimit: ReturnType<typeof setTimeout> | null = null
// Moves whose windows are locked for a commit; `requested` once the commit request is out. Its
// outcome, not a rewrite pass that happens to end, decides the reload.
const commits = new Map<string, { requested: boolean }>()
let getWindows: () => readonly WslMoveReloadableWindow[] = () => []
let landOnReload: () => void = () => {}

/** The full app windows, main window included. */
export function setWslMoveReloadableWindows(get: () => readonly WslMoveReloadableWindow[]): void {
  getWindows = get
}

/** Picks the view the reloaded page (or, with the window gone, the next launch) opens on. */
export function setWslMoveReloadLanding(land: () => void): void {
  landOnReload = land
}

export function isWslMoveWindowWriteHeld(): boolean {
  return held
}

/** Held, but the window's unsaved text is still the latest. */
export function isWslMoveUnsavedTextSaved(): boolean {
  return held && (!rewritten || typing)
}

function openWindows(): WslMoveReloadableWindow[] {
  return getWindows().filter((window) => !window.isDestroyed())
}

function clearLockLimit(): void {
  if (lockLimit) {
    clearTimeout(lockLimit)
    lockLimit = null
  }
}

function startLockLimit(): void {
  clearLockLimit()
  lockLimit = setTimeout(() => {
    lockLimit = null
    if (reloadOwed) {
      reloadHeldWindows()
      // The rewrite goes on: what is typed into the new pages is saved again before their reload.
      typing = true
    } else {
      unlockWindows()
    }
  }, WSL_MOVE_WINDOW_LOCK_LIMIT_MS)
}

function unlockWindows(): void {
  clearLockLimit()
  typing = true
  for (const window of openWindows()) {
    window.unlock()
  }
}

/** Input is back, unless a commit or a reload that is owed needs the windows locked; both end the lock. */
export function unlockWslMoveWindows(): void {
  if (commits.size === 0 && !reloadOwed && queuedReloads === 0) {
    unlockWindows()
  }
}

/** Unsaved files in any window, without a lock or a save. */
export async function wslMoveWindowUnsavedFiles(
  reason: WslMoveTypingLockReason
): Promise<WslMoveUnsavedFile[]> {
  return (await Promise.all(openWindows().map((window) => window.unsavedFiles(reason)))).flat()
}

/** Every window blocks input and saves; a later call saves again and restarts the limit. */
export async function lockWslMoveWindows(
  reason: WslMoveTypingLockReason = 'move'
): Promise<WslMoveWindowSave> {
  const { saved, unsavedFiles, ...lock } = await lockWindows(openWindows(), reason)
  // A caller that can wait must still own the lock on every page it will reload.
  return { saved: saved && (reason === 'move' || (lock.owned() && lock.coversAll())), unsavedFiles }
}

/** Give-back must keep the saved pages locked until the backend flush completes. */
export async function lockWslMoveWindowsForGiveBack(flush?: () => Promise<void>): Promise<void> {
  const windows = openWindows()
  const pages = flush ? watchPages(windows) : null
  try {
    const lock = await lockWindows(windows, 'give-back')
    if (
      !lock.saved ||
      !lock.owned() ||
      !lock.coversAll() ||
      held ||
      unsavedFilesReloadLoses(lock.unsavedFiles).length > 0
    ) {
      throw new Error('window_not_saved')
    }
    if (flush && pages) {
      await flush()
      const open = openWindows()
      if (open.length > 0 && (!lock.owned() || !open.every((window) => pages.has(window)))) {
        throw new Error('window_not_saved')
      }
    }
  } finally {
    pages?.forEach((stopWatching) => stopWatching())
  }
}

async function lockWindows(
  windows: readonly WslMoveReloadableWindow[],
  reason: WslMoveTypingLockReason
): Promise<WslMoveWindowSave & { owned: () => boolean; coversAll: () => boolean }> {
  const coversAll = (): boolean =>
    !windows.some((window) => window.isDestroyed()) && openWindows().length === windows.length
  if (windows.length === 0) {
    return { saved: true, unsavedFiles: [], owned: () => true, coversAll }
  }
  startLockLimit()
  const limit = lockLimit
  const saves = await Promise.all(windows.map((window) => window.lockAndSave(reason)))
  typing = lockLimit === null
  return {
    saved: saves.every(({ saved }) => saved),
    unsavedFiles: saves.flatMap(({ unsavedFiles }) => unsavedFiles),
    owned: () => limit === lockLimit,
    coversAll
  }
}

/** Before a commit request; always settled by `settleWslMoveWindowWriteHoldForCommit`. */
export function lockWslMoveWindowsForCommit(migrationId: string): Promise<WslMoveWindowSave> {
  commits.set(migrationId, { requested: false })
  return lockWslMoveWindows()
}

/** Whether one of these moves is the commit the windows are held for, so they reload in any case. */
export function isWslMoveCommitReloadDue(migrationIds: readonly string[]): boolean {
  return migrationIds.some((id) => commits.get(id)?.requested === true)
}

function watchPages(
  windows: readonly WslMoveReloadableWindow[]
): Map<WslMoveReloadableWindow, () => void> {
  const pages = new Map<WslMoveReloadableWindow, () => void>()
  for (const window of windows) {
    const stopWatching = window.onPageLeft(() => {
      stopWatching()
      pages.delete(window)
    })
    pages.set(window, stopWatching)
  }
  return pages
}

/**
 * A late rewrite, which can wait: false, with input back, unless every window saved and main holds
 * all its unsaved text. Looks before it locks, so an edit left open does not
 * interrupt the user at every retry. `rewrite` runs in the same tick as the last check, so the lock
 * cannot be lost, nor a window opened, in between.
 */
export async function rewriteWithWslMoveWindowsLocked(rewrite: () => void): Promise<boolean> {
  // Another move's commit has the windows, or their new pages are still loading.
  const taken = (): boolean => commits.size > 0 || held
  if (
    taken() ||
    unsavedFilesReloadLoses(await wslMoveWindowUnsavedFiles('late-rewrite')).length > 0 ||
    taken()
  ) {
    return false
  }
  const windows = openWindows()
  const pages = watchPages(windows)
  const { saved, unsavedFiles, owned, coversAll } = await lockWindows(windows, 'late-rewrite')
  const locked = owned() && coversAll() && pages.size === windows.length
  if (!saved || !locked || taken() || unsavedFilesReloadLoses(unsavedFiles).length > 0) {
    pages.forEach((stopWatching) => stopWatching())
    // Whoever took the lock since, or already ended it, decides when input is back.
    if (owned()) {
      unlockWslMoveWindows()
    }
    return false
  }
  holdWslMoveWindowWrites()
  rewrite()
  checkedPages = windows.length > 0 ? pages : null
  return true
}

/** Before a rewrite of window-owned state: holds the open windows' saves until they reload. */
export function holdWslMoveWindowWrites(): void {
  if (openWindows().length > 0) {
    held = true
    reloadOwed = true
    rewritten = true
    checkedPages = null
  }
}

/** Before a commit request: the host may publish the moved projects to the window from here on. */
export function holdWslMoveWindowWritesForCommit(migrationId: string): void {
  commits.set(migrationId, { requested: true })
  held ||= openWindows().length > 0
  if (lockLimit) {
    startLockLimit()
  }
}

/** The move stopped short of its commit request: input is back before anything is undone. */
export function unlockWslMoveWindowsWithoutCommit(migrationId: string): void {
  if (commits.get(migrationId)?.requested === false) {
    settleWslMoveWindowWriteHoldForCommit(migrationId, false)
  }
}

const commitRequested = (): boolean => [...commits.values()].some(({ requested }) => requested)

/** The commit request settled: committed, the windows reload; otherwise their saves resume. */
export function settleWslMoveWindowWriteHoldForCommit(
  migrationId: string,
  committed: boolean
): void {
  if (!commits.delete(migrationId)) {
    return
  }
  if (committed && held) {
    reloadOwed = true
    checkedPages = null
  }
  if (commits.size > 0) {
    return
  }
  if (reloadOwed) {
    saveAndReloadHeldWindows()
  } else if (queuedReloads === 0) {
    held = false
    unlockWindows()
  }
}

/** After the rewrite is on disk: reloads the held windows. A no-op when nothing was held. */
export function reloadWslMoveWindowWithWritesHeld(onReloaded: () => void = () => {}): void {
  if (!reloadOwed) {
    unlockWslMoveWindows()
    onReloaded()
    return
  }
  if (commitRequested()) {
    onReloaded()
    return
  }
  saveAndReloadHeldWindows(onReloaded)
}

/** After a late rewrite is on disk: its pages reload, unless the lock limit reloaded them already. */
export function reloadWslMoveWindowsAfterLateRewrite(): void {
  // A commit that began meanwhile has the windows locked, and reloads them when it settles.
  if (reloadOwed && commits.size === 0) {
    saveAndReloadHeldWindows()
  }
}

/** Holds and reloads the windows in one step; resolves once their next pages have loaded. */
export function reloadWslMoveWindowsNow(): Promise<void> {
  return new Promise((resolve) => {
    holdWslMoveWindowWrites()
    reloadWslMoveWindowWithWritesHeld(resolve)
  })
}

/** Windows the lock limit already gave back lock and save once more first. */
function saveAndReloadHeldWindows(onReloaded: () => void = () => {}): void {
  if (!typing || openWindows().length === 0) {
    reloadHeldWindows(onReloaded)
    return
  }
  void lockWslMoveWindows().then(() => {
    // Unless the lock limit reloaded them meanwhile.
    if (reloadOwed) {
      reloadHeldWindows(onReloaded)
    } else {
      onReloaded()
    }
  })
}

function reloadHeldWindows(onReloaded: () => void = () => {}): void {
  clearLockLimit()
  reloadOwed = false
  // Best-effort: a failed landing must not strand the hold or skip the reload.
  try {
    landOnReload()
  } catch (error) {
    console.warn('[wsl-move] Could not pick the view the reload opens on:', error)
  }
  const checked = checkedPages
  const windows = checked ? [...checked.keys()] : openWindows()
  checkedPages = null
  const loading = new Set(windows)
  const lift = (): void => {
    held = commitRequested() || reloadOwed
    rewritten = reloadOwed
    typing = true
    // A window opened since does not reload, but a later lock may have reached it.
    unlockWslMoveWindows()
    onReloaded()
  }
  if (loading.size === 0) {
    lift()
    return
  }
  for (const window of windows) {
    // Why override: unsaved text is on disk by now, and a vetoed reload would keep the stale page
    // with its saves dropped.
    const removeAllowUnload = window.allowUnload()
    const removeLift = window.onLoadedOrGone(() => {
      removeAllowUnload()
      removeLift()
      loading.delete(window)
      if (loading.size === 0) {
        lift()
      }
    })
  }
  // After the caller's reply reaches the renderer, so its awaited call settles first.
  queuedReloads += 1
  setImmediate(() => {
    queuedReloads -= 1
    for (const window of windows) {
      // A page replaced since the snapshot is new, and its own load lifts the hold.
      if (!window.isDestroyed() && (!checked || checked.has(window))) {
        window.reload()
      }
    }
  })
}
