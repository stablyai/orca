import type { MobileSessionGroups } from './mobile-session-groups'
import type { MobileSessionContentKeyboardLiftController } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import type { OpenUrlInOrcaController } from '../browser/tab-navigation/use-open-url-in-orca'
import type { MobileTerminalLinkOpenController } from '../terminal/session/links/use-mobile-terminal-link-open'
import type { MobileNativeChatHostOutageSession } from './native-chat/status/mobile-native-chat-host-outage'
import type { MobileAgentMessageNavigationScope } from './use-mobile-agent-message-navigation'
import type { MobileSessionMarkdownPaneController } from '../files/session-documents/MobileSessionMarkdownReader'
import type { MobileNativeChatForkProviderController } from './MobileNativeChatForkProvider'

export type MobileSessionActiveContentController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'screenLayout'
  | 'tabState'
  | 'terminalState'
  | 'terminalPreferences'
  | 'documents'
  | 'diffNotes'
  | 'creation'
  | 'dictationSettings'
  | 'toastState'
  | 'panes'
  | 'visiblePanes'
  | 'selection'
  | 'hostFeatures'
  | 'feedback'
  | 'dictationControls'
  | 'nativeChat'
  | 'subscriptions'
  | 'terminalSubscriber'
  | 'diffNoteActions'
  | 'tabReconciliation'
  | 'keyboardState'
  | 'preferenceFocus'
  | 'terminalWebview'
  | 'terminalInput'
  | 'fileActions'
  | 'accessorySelection'
  | 'attachments'
  | 'terminalCreate'
  | 'bulkClose'
  | 'presentation'
  | 'terminalFind'
  | 'panelRoutes'
  | 'bot'
  | 'hostSettings'
> &
  MobileSessionContentKeyboardLiftController &
  OpenUrlInOrcaController &
  MobileTerminalLinkOpenController &
  MobileNativeChatHostOutageSession &
  MobileAgentMessageNavigationScope &
  MobileSessionMarkdownPaneController &
  MobileNativeChatForkProviderController
