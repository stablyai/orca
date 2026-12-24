import type { IndexShortcutUiApi } from '../../../../../preload/api/window-ui/ui-index-shortcut-api'
import { noopUnsubscribe } from '../web-storage'

/** The web client has no main process routing digit jumps or held modifier keys. */
export const WEB_INDEX_SHORTCUT_API: IndexShortcutUiApi = {
  onJumpToWorktreeIndex: () => noopUnsubscribe,
  onJumpToTabIndex: () => noopUnsubscribe,
  onMainKeyInput: () => noopUnsubscribe
}
