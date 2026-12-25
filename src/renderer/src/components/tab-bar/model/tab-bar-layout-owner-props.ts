import { useAppStore } from '@/store/index'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { findTabAndWorktree } from '@/store/slices/tabs/tab-group-state'
import { nextAutoPinUnpinnedSessionIdsForManualPinChange } from '@/store/slices/tabs/worktree-chat-auto-pin-policy'

type PinnableItem = {
  unifiedTabId: string
  isPinned: boolean
  type?: string
  data?: { id: string }
}

type TabPinActions<Item extends PinnableItem> = {
  togglePinned: (item: Item, opts?: { layoutOwnerHandled?: boolean }) => void
  makePreviewFilePermanent: (fileId: string, tabId?: string) => void
}

/** Let main draw local pin changes; retain window actions for unsupported or paired-host ownership. */
export function withLayoutOwnerTabProps<Item extends PinnableItem>(
  actions: TabPinActions<Item>,
  worktreeId: () => string
): Pick<TabPinActions<Item>, 'togglePinned'> {
  return {
    togglePinned: (item) => {
      const nextIsPinned = !item.isPinned
      // Record manual unpin/re-pin before main's frame arrives so worktree chat auto-pin respects it.
      const stateBefore = useAppStore.getState()
      const found = findTabAndWorktree(stateBefore.unifiedTabsByWorktree, item.unifiedTabId)
      if (found) {
        const nextIds = nextAutoPinUnpinnedSessionIdsForManualPinChange(
          stateBefore,
          found.tab,
          nextIsPinned
        )
        if (nextIds !== null) {
          useAppStore.setState((state) =>
            state.settings
              ? { settings: { ...state.settings, autoPinWorktreeChatUnpinnedSessionIds: nextIds } }
              : state
          )
          void useAppStore.getState().updateSettings?.({
            autoPinWorktreeChatUnpinnedSessionIds: nextIds
          })
        }
      }
      // Main answered as today: this window pins its own copy, without asking main again.
      const today = (): void => {
        if (!item.isPinned && item.type === 'editor' && item.data) {
          actions.makePreviewFilePermanent(item.data.id, item.unifiedTabId)
        }
        actions.togglePinned(item, { layoutOwnerHandled: true })
      }
      const command = {
        type: 'setTabProps' as const,
        tabId: item.unifiedTabId,
        isPinned: nextIsPinned
      }
      const shown = (): void => {
        // Pinning must make preview files permanent while file-open ownership remains in the window.
        if (!item.isPinned && item.type === 'editor' && item.data) {
          actions.makePreviewFilePermanent(item.data.id, item.unifiedTabId)
        }
        void useAppStore.getState().recordFeatureInteraction?.('terminal-tabs')
      }
      if (
        !sendLayoutCommandToOwner(worktreeId(), command, {
          apply: shown,
          asToday: today
        })
      ) {
        today()
      }
    }
  }
}
