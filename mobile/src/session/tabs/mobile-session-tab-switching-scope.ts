import type { MobileSessionKeyboardStateModel } from '../../terminal/session/input-controls/use-mobile-session-keyboard-state'
import type { OpenTargetScope } from '../../terminal/session/streaming/mobile-terminal-stream-scopes'
import type { LateChatConfirmation } from './pending-session-selection'

export type SwitchSessionTabOptions = {
  activate?: boolean
  /** Verify a failed chat return against this file, even after a disconnect. */
  fallbackTabId?: string
  lateConfirmation?: LateChatConfirmation
  /** The user picked this tab, so its diff may start a stopped WSL distro (E9). */
  wakeWslDistro?: boolean
  /** Called if host activation fails while this switch is still the active selection. */
  onActivationFailed?: () => void
}

export type MobileSessionTabSwitchingScope = Pick<
  MobileSessionKeyboardStateModel,
  | 'worktreeId'
  | 'selectedSessionTabIdRef'
  | 'fetchSessionTabs'
  | 'client'
  | 'sessionTabs'
  | 'setActiveHandle'
  | 'setSplitTerminalHandles'
  | 'setActiveSessionTabId'
  | 'activeSessionTabId'
  | 'markdownDocs'
  | 'fileDocs'
  | 'orphanedMarkdownTabIdsRef'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'terminalDiagnosticsRef'
  | 'activeHandleRef'
  | 'activeSessionTabIdRef'
  | 'pendingBrowserFocusPageIdRef'
  | 'tabSwitchSeqRef'
  | 'visibleTerminalHandlesRef'
  | 'activeSessionTabTypeRef'
  | 'pendingSelectionRef'
  | 'switchSessionTabRef'
  | 'unsubscribeTerminal'
  | 'subscribeToTerminal'
  | 'readMarkdownTab'
  | 'readFileTab'
  | 'showToast'
> &
  OpenTargetScope
