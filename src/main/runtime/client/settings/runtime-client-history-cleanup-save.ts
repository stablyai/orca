import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  touchesHistoryCleanup,
  type WorkspaceChatHistorySettings
} from '../../../../shared/settings/workspace-chat-history-settings'

type FlushStore = Pick<RuntimeStore, 'flushPendingOrThrowAsync'>

/** Saves a history cleanup change before settings.update replies, and reports it unsaved from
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
   *  A failed save doesn't fail the update, which already applied: the reply reports it unsaved. */
  async save(store: FlushStore, updates: WorkspaceChatHistorySettings): Promise<void> {
    const retry = this.unsaved && Object.values(updates).every((value) => value === undefined)
    if ((!touchesHistoryCleanup(updates) && !retry) || !store.flushPendingOrThrowAsync) {
      return
    }
    const covered = this.applied
    try {
      // Drained, so the value the reply reads next is the one on disk.
      await store.flushPendingOrThrowAsync()
      this.saved = Math.max(this.saved, covered)
    } catch (error) {
      console.warn('[settings] history cleanup change not saved', error)
    }
  }
}
