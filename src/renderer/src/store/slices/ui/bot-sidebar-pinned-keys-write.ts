// Pinned bot keys are written whole, so an echo of an older write would undo a newer pin or unpin.
import { normalizeBotSidebarPinnedKeys } from '../../../../../shared/bots/bot-sidebar-view'
import { preserveStringArrayIdentity } from './ui-slice-hydration-array-identity'

let pendingWrites = 0

/** Persists the whole list; until every such write settles, hydration keeps this window's list. */
export function writeBotSidebarPinnedKeys(keys: readonly string[]): void {
  pendingWrites += 1
  // A synchronous throw must not leave hydration held for good.
  new Promise<unknown>((resolve) => resolve(window.api.ui.set({ botSidebarPinnedKeys: [...keys] })))
    .catch(console.error)
    .finally(() => {
      pendingWrites -= 1
    })
}

/**
 * The pinned keys hydration adopts: this window's own while a write is in flight (main echoes each
 * write in order, so the last echo is ours), else the persisted list. A failed write stops holding;
 * the next echo reconverges.
 */
export function hydrateBotSidebarPinnedKeys(
  persisted: unknown,
  local: readonly string[]
): readonly string[] {
  return pendingWrites > 0
    ? local
    : preserveStringArrayIdentity(local, normalizeBotSidebarPinnedKeys(persisted))
}
