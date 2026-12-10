import type { usePluginCommands } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { PhysicalModifierToken } from '../../../../shared/keybindings/types'
import type { useAppShortcutActions } from '../../hooks/app-commands/use-app-shortcut-actions'
import type { useAppStore } from '../../store/index'

type AppStoreState = ReturnType<typeof useAppStore.getState>

// Share dispatch between KeyboardEvent and synthetic double-tap input.
export type ShortcutDispatchInput = {
  isComposing?: boolean
  altGraph?: boolean
  key?: string
  code?: string
  altKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  doubleTapModifier?: PhysicalModifierToken
  target: EventTarget | null
  defaultPrevented: boolean
  preventDefault: () => void
}

export type AppShortcutActions = ReturnType<typeof useAppShortcutActions>

export type AppShortcutState = {
  activeView: AppStoreState['activeView']
  activeWorktreeId: AppStoreState['activeWorktreeId']
  actions: AppShortcutActions
  creationLayoutActive: boolean
  /** From the keybinding snapshot: false keeps floating chords and maximize inert. */
  floatingWorkspaceShortcutsActive: boolean
  floatingTerminalOpen: boolean
  floatingVisibleTabCount: number
  keybindings: AppStoreState['keybindings']
  openFloatingWorkspaceMaximized: () => void
  pluginCommands: ReturnType<typeof usePluginCommands>
  setFloatingTerminalOpen: (open: boolean) => void
  terminalShortcutPolicy: NonNullable<AppStoreState['settings']>['terminalShortcutPolicy']
  workspaceChromeActive: boolean
}
