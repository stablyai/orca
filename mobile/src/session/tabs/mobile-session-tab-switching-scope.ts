import type { MobileSessionGroups } from '../mobile-session-groups'
import type { LateChatConfirmation } from './pending-session-selection'

export type SwitchSessionTabOptions = {
  activate?: boolean
  /** Verify a failed chat return against this file, even after a disconnect. */
  fallbackTabId?: string
  lateConfirmation?: LateChatConfirmation
  /** The user picked this tab, so its diff may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  /** Called if host activation fails while this switch is still the active selection. */
  onActivationFailed?: () => void
}

export type MobileSessionTabSwitchingScope = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'documents'
  | 'creation'
  | 'panes'
  | 'streams'
  | 'selection'
  | 'feedback'
  | 'subscriptions'
  | 'terminalSubscriber'
  | 'tabApplication'
  | 'documentReaders'
  | 'tabReconciliation'
>
