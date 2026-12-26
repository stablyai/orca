import type { MobileSessionGroups } from '../mobile-session-groups'

export type MobileSessionCloseActionsScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'terminalState'
  | 'documents'
  | 'sheets'
  | 'streams'
  | 'selection'
  | 'feedback'
  | 'subscriptions'
  | 'terminalSubscriber'
  | 'terminalList'
  | 'tabApplication'
  | 'tabReconciliation'
  | 'tabSwitching'
>
