import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  touchesHistoryCleanup,
  type WorkspaceChatHistorySettings
} from '../../../../shared/settings/workspace-chat-history-settings'

/** Saves a history cleanup change before settings.update replies, and remembers a failed save.
 *  Runs after the update's reconciliation, so a failed save can't skip it. */
export class HistoryCleanupSave {
  /** Reported to clients: a restart could revert the cleanup switches they see. */
  unsaved = false

  async save(
    store: Pick<RuntimeStore, 'flushPendingOrThrowAsync'>,
    updates: WorkspaceChatHistorySettings
  ): Promise<void> {
    if (!touchesHistoryCleanup(updates) || !store.flushPendingOrThrowAsync) {
      return
    }
    try {
      // Drained, so the value the reply reads next is the one on disk.
      await store.flushPendingOrThrowAsync()
      this.unsaved = false
    } catch (error) {
      this.unsaved = true
      throw error
    }
  }
}
