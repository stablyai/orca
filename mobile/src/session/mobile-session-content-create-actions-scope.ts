import type { MobileSessionTerminalCreateActionsModel } from '../terminal/session/creation/use-mobile-session-terminal-create-actions'

export type MobileSessionContentCreateActionsScope = Pick<
  MobileSessionTerminalCreateActionsModel,
  | 'worktreeId'
  | 'client'
  | 'tabSwitchSeqRef'
  | 'setCreatingBrowser'
  | 'creatingMarkdown'
  | 'setCreatingMarkdown'
  | 'setCreateError'
  | 'pendingBrowserFocusPageIdRef'
  | 'sessionTabsRef'
  | 'switchSessionTabRef'
  | 'handleCreateBrowserRef'
  | 'browserScreencastSupportedRef'
  | 'scheduleDelayedAction'
  | 'showToast'
  | 'fetchSessionTabs'
  | 'fetchPendingBrowserSessionTabs'
>
