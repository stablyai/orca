// Pinned bot keys are written whole, so an echo of an older write would undo a newer pin or unpin.
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeBotSidebarPinnedKeys } from '../../../../../shared/bots/bot-sidebar-view'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'

type ReconcilePinnedKeys = (persisted: readonly string[]) => void

let pendingWrites = 0
let writeGeneration = 0
let stateGeneration = 0
let latestWriteFailed = false
let deferredPersisted: { value: unknown } | null = null

/** Persists the whole list; until every such write settles, hydration keeps this window's list. */
export function writeBotSidebarPinnedKeys(
  keys: readonly string[],
  onReconcile?: ReconcilePinnedKeys
): void {
  pendingWrites += 1
  writeGeneration += 1
  stateGeneration += 1
  const generation = writeGeneration
  latestWriteFailed = false
  // A synchronous throw must not leave hydration held for good.
  new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSidebarPinnedKeys: [...keys] })))
    .catch((error) => {
      console.error(error)
      if (generation === writeGeneration) {
        latestWriteFailed = true
      }
    })
    .finally(() => {
      pendingWrites -= 1
      if (pendingWrites > 0) {
        return
      }
      const shouldReconcile = latestWriteFailed
      const snapshot = deferredPersisted
      latestWriteFailed = false
      deferredPersisted = null
      if (!shouldReconcile || !onReconcile) {
        return
      }
      if (snapshot !== null) {
        onReconcile(normalizeBotSidebarPinnedKeys(snapshot.value))
      }
      if (typeof window.api?.ui?.get !== 'function') {
        return
      }
      const settledStateGeneration = stateGeneration
      new Promise<PersistedUIState | undefined>((resolve) => resolve(window.api.ui.get()))
        .then((ui) => {
          if (pendingWrites === 0 && stateGeneration === settledStateGeneration && ui) {
            onReconcile(normalizeBotSidebarPinnedKeys(ui.botSidebarPinnedKeys))
          }
        })
        .catch(console.error)
    })
}

/**
 * The pinned keys hydration adopts: this window's own while a write is in flight (main echoes each
 * write in order, so the last echo is ours), else the persisted list. Echoes received while writes
 * are in flight are held so a final write failure reconciles back to persisted state immediately.
 */
export function hydrateBotSidebarPinnedKeys(
  persisted: unknown,
  local: readonly string[]
): readonly string[] {
  if (pendingWrites > 0) {
    deferredPersisted = { value: persisted }
    return local
  }
  stateGeneration += 1
  deferredPersisted = null
  return preserveStringArrayIdentity(local, normalizeBotSidebarPinnedKeys(persisted))
}
