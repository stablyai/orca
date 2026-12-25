/** The window-owned steps of a committed move that are tried again under windows people type in. */
import { errorMessage } from '../../../../shared/errors/error-message'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  reloadWslMoveWindowsAfterLateRewrite,
  rewriteWithWslMoveWindowsLocked
} from '../quiescence/wsl-move-window-write-hold'
import { unsavedFilesReloadLoses } from '../terminal-state/wsl-move-unsaved-text'
import {
  pendingWslMoveDesktopRewriteStores,
  type WslMoveWindowStateStore
} from './wsl-move-desktop-rewrite-stores'
import {
  keepSavedTextIfPossible,
  readCommittedCutover,
  recordStoreRewritten,
  storeTimeoutOf,
  withStoreTimeout,
  wslMoveDesktopRewriteContext,
  type WslMoveDesktopRewritePassOptions
} from './wsl-move-rewrite-step'

function pendingWindowStores(cutover: WslMoveCutover | null): WslMoveWindowStateStore[] {
  return pendingWslMoveDesktopRewriteStores(cutover?.rewrittenStores ?? []).flatMap((store) =>
    cutover && store.side === 'main' && store.windowState ? [store] : []
  )
}

/**
 * The window-owned steps of every move, when no commit holds the windows. They run in one go, so a
 * page either was locked and checked before them or opens on what they wrote; only the former
 * reload, and before the slower steps. If a reload could lose text, these steps wait for a later pass.
 */
export async function rewriteWindowStateLate(
  options: WslMoveDesktopRewritePassOptions,
  migrationIds: readonly string[],
  warn: (message: string) => void
): Promise<void> {
  const { userDataPath } = options
  const readWindowStores = (id: string) =>
    pendingWindowStores(readCommittedCutover(userDataPath, id))
  const [first] = migrationIds.flatMap(readWindowStores)
  if (!first) {
    return
  }
  // The seed is recorded before its flush, so a profile that cannot be written must stop it first.
  await withStoreTimeout(() => first.flush(), storeTimeoutOf(options), 'profile flush')
  const written: { migrationId: string; store: WslMoveWindowStateStore }[] = []
  const rewrote = await rewriteWithWslMoveWindowsLocked(
    (files) => unsavedFilesReloadLoses(files, first.windowState()).length === 0,
    () => {
      for (const migrationId of migrationIds) {
        try {
          const cutover = readCommittedCutover(userDataPath, migrationId)
          const stores = pendingWindowStores(cutover)
          if (!cutover || stores.length === 0) {
            continue
          }
          keepSavedTextIfPossible(cutover)
          for (const store of stores) {
            store.run(wslMoveDesktopRewriteContext(userDataPath, cutover))
            written.push({ migrationId, store })
          }
        } catch (error) {
          warn(`[wsl-move] Desktop rewrite of move ${migrationId} paused: ${errorMessage(error)}`)
        }
      }
    }
  )
  if (!rewrote) {
    warn('[wsl-move] Desktop rewrite waits: reloading the windows now could lose text')
    return
  }
  const paused = new Set<string>()
  for (const { migrationId, store } of written) {
    if (paused.has(migrationId)) {
      continue
    }
    try {
      await withStoreTimeout(() => store.flush(), storeTimeoutOf(options), `${store.id} flush`)
      recordStoreRewritten(userDataPath, migrationId, store.id)
    } catch (error) {
      // Its other steps wait for the next pass; the other moves still finish.
      paused.add(migrationId)
      warn(`[wsl-move] Desktop rewrite of move ${migrationId} paused: ${errorMessage(error)}`)
    }
  }
  reloadWslMoveWindowsAfterLateRewrite()
}
