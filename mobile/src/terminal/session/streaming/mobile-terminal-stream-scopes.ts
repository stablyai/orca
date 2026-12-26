import type { MobileSessionGroups } from '../../../session/mobile-session-groups'

// The groups each stream helper reads; every caller passes all of them.
export type ChatCoverScope = Pick<MobileSessionGroups, 'selection' | 'nativeChat'>
export type OpenTarget = Pick<MobileSessionGroups['subscriptions'], 'awaitingInitialRouteOpenRef'>
export type HeldOpenScope = Pick<MobileSessionGroups, 'panes' | 'selection'>
export type RouteOpenScope = Pick<MobileSessionGroups, 'tabState' | 'selection' | 'subscriptions'>
export type ExplicitTerminalOpenScope = Pick<
  MobileSessionGroups,
  | 'connection'
  | 'connectionRefs'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'nativeChat'
  | 'subscriptions'
>
export type TerminalSubscriptionArmScope = Pick<
  MobileSessionGroups,
  'terminalState' | 'streams' | 'selection' | 'feedback' | 'nativeChat' | 'subscriptions'
>
export type PendingTerminalSelectionScope = Pick<
  MobileSessionGroups,
  'panes' | 'streams' | 'selection' | 'subscriptions'
>
export type ActiveTerminalScope = Pick<MobileSessionGroups, 'tabState' | 'panes' | 'selection'>
export type ActiveTabSelectionScope = ActiveTerminalScope &
  Pick<MobileSessionGroups, 'subscriptions' | 'terminalSubscriber'>
