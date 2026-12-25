import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'
import type {
  ExplicitTerminalOpenScope,
  TerminalSubscriptionArmScope
} from './mobile-terminal-stream-scopes'

export type MobileSessionTerminalSubscriptionScope = Pick<
  MobileSessionTerminalSubscriptionFoundationModel,
  | 'client'
  | 'clientId'
  | 'terminalCwdRef'
  | 'getTerminalPaneViewport'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'initializedHandlesRef'
  | 'terminalResume'
  | 'terminalDiagnosticsRef'
  | 'viewportResubscribeBudgetRef'
  | 'webReadyHandlesRef'
  | 'activeHandleRef'
  | 'subscribeSeqRef'
  | 'layoutSeqRef'
  | 'scheduleDelayedAction'
  | 'showToast'
  | 'markNativeChatInputLeaseReady'
  | 'showNativeChatRef'
  | 'getTerminalRef'
  | 'unsubscribeTerminal'
  | 'signalTerminalInventoryRecovery'
  | 'selectedSessionTabIdRef'
  | 'routeShownRef'
  | 'viewportRef'
  | 'viewportMeasuredRef'
  | 'terminalFrameRef'
> &
  ExplicitTerminalOpenScope &
  TerminalSubscriptionArmScope
