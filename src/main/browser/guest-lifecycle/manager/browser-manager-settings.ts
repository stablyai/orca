import type { KeybindingOverrides } from '../../../../shared/keybindings/types'

export type BrowserManagerSettings = {
  keybindings?: KeybindingOverrides
  mobileEmulatorEnabled?: boolean
  swipeHistoryNavigation?: boolean
  /** Absent = inactive, so guests never claim the floating chords by default. */
  floatingWorkspaceShortcutsActive?: boolean
}
