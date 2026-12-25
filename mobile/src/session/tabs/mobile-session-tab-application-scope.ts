import type { MobileSessionTerminalListModel } from '../../terminal/session/inventory/use-mobile-session-terminal-list'
import type { OrphanedMarkdownDraftsScope } from '../../files/session-documents/orphaned-markdown-draft-tabs'
import type {
  PendingTerminalSelectionScope,
  ActiveTabSelectionScope
} from '../../terminal/session/streaming/mobile-terminal-stream-scopes'

export type MobileSessionTabApplicationScope = Pick<
  MobileSessionTerminalListModel,
  | 'hostId'
  | 'worktreeId'
  | 'setTerminals'
  | 'terminalsRef'
  | 'setSessionTabs'
  | 'sessionTabsRef'
  | 'setActiveSessionTabId'
  | 'activeSessionTabIdRef'
  | 'selectedSessionTabIdRef'
  | 'activeHandleRef'
  | 'activeSessionTabTypeRef'
  | 'pendingSelectionRef'
  | 'unsubscribeTerminal'
  | 'setSplitTerminalHandles'
  | 'appliedSnapshotMarkerRef'
  | 'appliedSessionTabsRevisionRef'
  | 'closedTabTombstonesRef'
  | 'setFileDocs'
  | 'initialSessionAutoCreateRef'
  | 'terminalRowHandlesRef'
  | 'closingTerminalTabsRef'
  | 'lastKnownTerminalCountRef'
  | 'setTerminalsLoaded'
  | 'tabSwitchSeqRef'
  | 'pendingBrowserFocusPageIdRef'
  | 'nativeChatController'
  | 'clientRef'
  | 'setActiveHandle'
  | 'subscribeToTerminal'
  | 'terminalDiagnosticsRef'
  | 'creatingTerminalRef'
  | 'setCreating'
> &
  OrphanedMarkdownDraftsScope &
  PendingTerminalSelectionScope &
  ActiveTabSelectionScope
