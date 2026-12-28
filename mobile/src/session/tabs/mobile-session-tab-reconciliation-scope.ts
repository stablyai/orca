import type { MobileSessionGroups } from '../mobile-session-groups'

export type MobileSessionTabReconciliationScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'terminalState'
  | 'documents'
  | 'creation'
  | 'sheets'
  | 'streams'
  | 'gestureQueues'
  | 'selection'
  | 'inventoryRecovery'
  | 'hostFeatures'
  | 'streamDisplay'
  | 'terminalList'
  | 'tabApplication'
>
