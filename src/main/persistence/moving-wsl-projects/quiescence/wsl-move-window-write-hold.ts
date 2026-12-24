/**
 * A window hydrated before a move's desktop rewrite (or before "Use on this computer again") holds
 * stale state, and every save it makes would write that back. So its saves (session, UI, the unload
 * checkpoint) are held until its next page has loaded, and main reloads it; the new page reads the
 * rewritten state from disk. One path for move and undo.
 *
 * Typed text must survive that reload, so the windows first save and take no more input. That lock
 * always ends within WSL_MOVE_WINDOW_LOCK_LIMIT_MS: in the reload, or, while a commit's outcome is
 * still unknown, by unlocking; then unsaved editor text is the one thing still saved.
 */

import type { WslMoveWindowSave } from '../../../../shared/wsl-move/wsl-move-typing-lock'

export const WSL_MOVE_WINDOW_LOCK_LIMIT_MS = 20_000

export type WslMoveReloadableWindow = {
  isDestroyed: () => boolean
  reload: () => void
  /** Blocks input, then saves; not `saved` when the window did not answer or could not save. */
  lockAndSave: () => Promise<WslMoveWindowSave>
  unlock: () => void
  /** Lets the next unload past a beforeunload veto; returns its removal. */
  allowUnload: () => () => void
  /** Calls back once the next page has loaded or the window is gone; returns its removal. */
  onLoadedOrGone: (listener: () => void) => () => void
}

let held = false
let reloadOwed = false
// From then on the store is newer than the window: not even its unsaved text may be saved.
let rewritten = false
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

/** Held, but with nothing rewritten yet: the window's unsaved text is still the latest. */
export function isWslMoveUnsavedTextSaved(): boolean {
  return held && !rewritten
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

function unlockWindows(): void {
  clearLockLimit()
  for (const window of openWindows()) {
    window.unlock()
  }
}

/** Every window blocks input and saves; a later call saves again and restarts the limit. */
export async function lockWslMoveWindows(): Promise<WslMoveWindowSave> {
  const windows = openWindows()
  if (windows.length === 0) {
    return { saved: true, unsavedFiles: [] }
  }
  clearLockLimit()
  lockLimit = setTimeout(() => {
    lockLimit = null
    if (reloadOwed) {
      reloadHeldWindows()
    } else {
      unlockWindows()
    }
  }, WSL_MOVE_WINDOW_LOCK_LIMIT_MS)
  const saves = await Promise.all(windows.map((window) => window.lockAndSave()))
  return {
    saved: saves.every(({ saved }) => saved),
    unsavedFiles: saves.flatMap(({ unsavedFiles }) => unsavedFiles)
  }
}

/** Before a commit request; always settled by `settleWslMoveWindowWriteHoldForCommit`. */
export function lockWslMoveWindowsForCommit(migrationId: string): Promise<WslMoveWindowSave> {
  commits.set(migrationId, { requested: false })
  return lockWslMoveWindows()
}

/** Before a rewrite of window-owned state: holds the open windows' saves until they reload. */
export function holdWslMoveWindowWrites(): void {
  if (openWindows().length > 0) {
    held = true
    reloadOwed = true
    rewritten = true
  }
}

/** Before a commit request: the host may publish the moved projects to the window from here on. */
export function holdWslMoveWindowWritesForCommit(migrationId: string): void {
  commits.set(migrationId, { requested: true })
  held ||= openWindows().length > 0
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
  }
  if (commits.size > 0) {
    return
  }
  if (reloadOwed) {
    reloadHeldWindows()
  } else {
    held = false
    unlockWindows()
  }
}

/** After the rewrite is on disk: reloads the held windows. A no-op when nothing was held. */
export function reloadWslMoveWindowWithWritesHeld(onReloaded: () => void = () => {}): void {
  if (!reloadOwed) {
    if (commits.size === 0) {
      unlockWindows()
    }
    onReloaded()
    return
  }
  if (commitRequested()) {
    onReloaded()
    return
  }
  reloadHeldWindows(onReloaded)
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
  const windows = openWindows()
  const loading = new Set(windows)
  const lift = (): void => {
    held = commitRequested() || reloadOwed
    rewritten = reloadOwed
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
  setImmediate(() => {
    for (const window of windows) {
      if (!window.isDestroyed()) {
        window.reload()
      }
    }
  })
}
