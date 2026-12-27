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
  wslMoveUnflushedSeeds,
  type WslMoveWindowStateStore
} from './wsl-move-desktop-rewrite-stores'
import {
  keepSavedTextIfPossible,
  readCommittedCutover,
  recordFlushedSeeds,
  recordStoreRewritten,
  rememberUnflushedSeeds,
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
  const pending = migrationIds.flatMap((id) =>
    pendingWindowStores(readCommittedCutover(userDataPath, id))
  )
  const [first] = pending
  if (!first) {
    return
  }
  const forEachMove = (step: (migrationId: string) => void): void => {
    for (const migrationId of migrationIds) {
      try {
        step(migrationId)
      } catch (error) {
        warn(`[wsl-move] Desktop rewrite of move ${migrationId} paused: ${errorMessage(error)}`)
      }
    }
  }
  const flushAndRecordSeeds = async (stores: readonly WslMoveWindowStateStore[]) => {
    // They share the profile's flush, so this is one write.
    for (const flush of new Set(stores.map((store) => store.flush))) {
      await withStoreTimeout(flush, storeTimeoutOf(options), 'profile flush')
    }
    forEachMove((migrationId) => recordFlushedSeeds(userDataPath, migrationId))
  }
  // Seeds of a pass whose flush failed: these steps may wait long, so they are not left to the end.
  if (migrationIds.some((id) => wslMoveUnflushedSeeds.has(id))) {
    await flushAndRecordSeeds(pending)
  }
  const written: { migrationId: string; store: WslMoveWindowStateStore }[] = []
  const rewrote = await rewriteWithWslMoveWindowsLocked(
    (files) => unsavedFilesReloadLoses(files, first.windowState()).length === 0,
    () =>
      forEachMove((migrationId) => {
        const cutover = readCommittedCutover(userDataPath, migrationId)
        const stores = pendingWindowStores(cutover)
        if (!cutover || stores.length === 0) {
          return
        }
        keepSavedTextIfPossible(cutover)
        for (const store of stores) {
          store.run({
            ...wslMoveDesktopRewriteContext(userDataPath, cutover),
            recordSeededHostWorkspaceIds: (ids) => rememberUnflushedSeeds(migrationId, ids)
          })
          written.push({ migrationId, store })
        }
      })
  )
  if (!rewrote) {
    warn('[wsl-move] Desktop rewrite waits: reloading the windows now could lose text')
    return
  }
  try {
    await flushAndRecordSeeds(written.map(({ store }) => store))
    forEachMove((migrationId) => {
      for (const { store } of written.filter((entry) => entry.migrationId === migrationId)) {
        recordStoreRewritten(userDataPath, migrationId, store.id)
      }
    })
  } finally {
    reloadWslMoveWindowsAfterLateRewrite()
  }
}
