import type { SleepingMailUiApi } from './ui-sleeping-mail-api'
import type { TabViewModeUiApi } from './ui-tab-view-mode-api'
import type { WslMoveTypingLockUiApi } from './ui-wsl-move-typing-lock-api'

/** UI command events declared in their own modules and joined to the main list. */
export type UiCommandEventExtensions = SleepingMailUiApi & TabViewModeUiApi & WslMoveTypingLockUiApi
