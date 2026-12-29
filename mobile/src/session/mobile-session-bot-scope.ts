import type { MobileSessionGroups } from './mobile-session-groups'

export type MobileSessionBotScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'screenLayout'
  | 'sheets'
  | 'selection'
  | 'feedback'
  | 'nativeChat'
  | 'tabReconciliation'
  | 'bulkClose'
  | 'panelRoutes'
>
