import type { MobileSessionGroups } from '../../../session/mobile-session-groups'

export type MobileSessionTerminalCreateScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'tabState'
  | 'terminalState'
  | 'creation'
  | 'connectionRefs'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'feedback'
  | 'nativeChat'
  | 'subscriptions'
  | 'terminalSubscriber'
  | 'tabReconciliation'
>
