import type { MobileSessionGroups } from '../mobile-session-groups'

export type MobileSessionTabApplicationScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'tabState'
  | 'terminalState'
  | 'documents'
  | 'creation'
  | 'connectionRefs'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'nativeChat'
  | 'subscriptions'
  | 'terminalSubscriber'
  | 'terminalList'
>
