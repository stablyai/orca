import type { MobileSessionAttachmentsModel } from '../../../files/attachments/use-mobile-session-attachments'
import type { MobileTerminalCreateRouteOwnerScope } from './use-mobile-terminal-create-route-owner'
import type { PendingTerminalSelectionScope } from '../streaming/mobile-terminal-stream-scopes'
import type { MobileSessionQuickCommandLaunchScope } from '../../quick-commands/mobile-session-quick-command-launch'

export type MobileSessionTerminalCreateScope = Pick<
  MobileSessionAttachmentsModel,
  | 'worktreeId'
  | 'client'
  | 'hostCapabilities'
  | 'setTerminals'
  | 'terminalsRef'
  | 'setSessionTabs'
  | 'setActiveHandle'
  | 'activeSessionTabId'
  | 'activeSessionTabIdRef'
  | 'selectedSessionTabIdRef'
  | 'setActiveSessionTabId'
  | 'setCreating'
  | 'creatingTerminalRef'
  | 'setCreateError'
  | 'deviceTokenRef'
  | 'activeHandleRef'
  | 'activeSessionTabTypeRef'
  | 'pendingSelectionRef'
  | 'scheduleDelayedAction'
  | 'showToast'
  | 'unsubscribeTerminal'
  | 'subscribeToTerminal'
  | 'fetchSessionTabs'
  | 'sessionTabsRef'
  | 'nativeChatController'
> &
  MobileTerminalCreateRouteOwnerScope &
  PendingTerminalSelectionScope &
  MobileSessionQuickCommandLaunchScope
