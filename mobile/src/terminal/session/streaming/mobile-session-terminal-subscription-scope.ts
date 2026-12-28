import type { MobileSessionGroups } from '../../../session/mobile-session-groups'

export type MobileSessionTerminalSubscriptionScope = Pick<
  MobileSessionGroups,
  | 'connection'
  | 'tabState'
  | 'terminalState'
  | 'connectionRefs'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'inventoryRecovery'
  | 'feedback'
  | 'nativeChat'
  | 'subscriptions'
>
