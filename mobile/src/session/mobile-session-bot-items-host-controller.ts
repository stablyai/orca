import type { MobileSessionGroups } from './mobile-session-groups'
import type { MobileConnectSignInController } from './use-mobile-connect-sign-in'

export type MobileSessionBotItemsHostController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'screenLayout'
  | 'tabState'
  | 'sheets'
  | 'dictationSettings'
  | 'hostDetails'
  | 'hostFeatures'
  | 'feedback'
  | 'dictationControls'
  | 'nativeChat'
  | 'tabSwitching'
  | 'bot'
  | 'nativeSessions'
  | 'fileActions'
> &
  MobileConnectSignInController
