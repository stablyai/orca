import type { MobileSessionTerminalListModel } from '../inventory/use-mobile-session-terminal-list'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'

type Sub = MobileSessionTerminalSubscriptionFoundationModel
type ListModel = MobileSessionTerminalListModel

// The stream helpers take these as Partial, so a caller names the scope it owes them in its own input.
export type ChatCoverScope = Pick<Sub, 'showNativeChatRef' | 'activeHandleRef'>
export type OpenTargetScope = Pick<Sub, 'awaitingInitialRouteOpenRef'>
export type HeldOpenScope = Pick<Sub, 'visibleTerminalHandlesRef' | 'pendingSelectionRef'>
export type RouteOpenScope = OpenTargetScope &
  Pick<Sub, 'activeHandleRef' | 'activeSessionTabTypeRef' | 'activeSessionTabIdRef'>
export type ExplicitTerminalOpenScope = ChatCoverScope &
  HeldOpenScope &
  OpenTargetScope &
  Pick<
    Sub,
    | 'client'
    | 'clientId'
    | 'clientRef'
    | 'explicitOpenHandlesRef'
    | 'getTerminalPaneViewport'
    | 'leaseOnlyHandlesRef'
    | 'subscribeSeqRef'
    | 'subscribingHandlesRef'
    | 'terminalModesRef'
    | 'terminalResume'
    | 'terminalUnsubsRef'
    | 'unsubscribeTerminalRef'
    | 'viewportRef'
  >
export type TerminalSubscriptionArmScope = ChatCoverScope &
  Pick<
    Sub,
    | 'subscribingHandlesRef'
    | 'leaseOnlyHandlesRef'
    | 'terminalModesRef'
    | 'setTerminalModes'
    | 'subscribeSeqRef'
    | 'explicitOpenHandlesRef'
    | 'getTerminalRef'
    | 'scheduleDelayedAction'
    | 'unsubscribeTerminalRef'
  >
export type PendingTerminalSelectionScope = OpenTargetScope &
  Pick<ListModel, 'pendingSelectionRef' | 'visibleTerminalHandlesRef' | 'explicitOpenHandlesRef'>
export type ActiveTerminalScope = Pick<
  ListModel,
  'activeHandleRef' | 'visibleTerminalHandlesRef' | 'setActiveHandle'
>
export type ActiveTabSelectionScope = ActiveTerminalScope &
  OpenTargetScope &
  Pick<ListModel, 'subscribeToTerminal'>
