import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  touchesHistoryCleanup,
  type WorkspaceChatHistorySettings
} from '../../../../shared/settings/workspace-chat-history-settings'

// Replies well inside the desktop editor's 15 s request timeout.
const SAVE_REPLY_WAIT_MS = 5_000

export type FlushStore = Pick<RuntimeStore, 'flushPendingOrThrowAsync'>

/** Saves a history cleanup change, briefly holding settings.update's reply, and reports it unsaved from
 *  the moment it applies until a save that started after it lands. */
export class HistoryCleanupSave {
  private applied = 0
  private saved = 0

  /** Reported to clients: a restart could revert the cleanup switches they see. */
  get unsaved(): boolean {
    return this.saved < this.applied
  }

  /** Applies the update at once, so a sweep never runs past an Off, and from then on reports a
   *  cleanup change unsaved, so a read before its save finishes still shows it. */
  apply(
    store: Pick<RuntimeStore, 'updateSettings' | 'flushPendingOrThrowAsync'>,
    updates: WorkspaceChatHistorySettings,
    patch: Partial<GlobalSettings>
  ): void {
    store.updateSettings?.(patch, { notifyListeners: true })
    if (touchesHistoryCleanup(updates) && store.flushPendingOrThrowAsync) {
      this.applied += 1
    }
  }

  /** Runs after the update's reconciliation. An update naming no setting finishes an earlier save,
   *  which is how a client retries without resending values; an unrelated update doesn't wait for it.
   *  The reply waits a bounded time: a slower or failed save doesn't fail the update, which already
   *  applied, so the reply reports it unsaved and a save that lands later clears that. */
  async save(store: FlushStore, updates: WorkspaceChatHistorySettings): Promise<void> {
    const retry = this.unsaved && Object.values(updates).every((value) => value === undefined)
    if ((!touchesHistoryCleanup(updates) && !retry) || !store.flushPendingOrThrowAsync) {
      return
    }
    const covered = this.applied
    // Drains to a stable generation, so a save that lands covers every change applied before it.
    const landed = store.flushPendingOrThrowAsync().then(
      () => {
        this.saved = Math.max(this.saved, covered)
      },
      (error: unknown) => console.warn('[settings] history cleanup change not saved', error)
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        landed,
        new Promise<void>((resolve) => (timer = setTimeout(resolve, SAVE_REPLY_WAIT_MS)))
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}
