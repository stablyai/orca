import { describe, expect, it, vi } from 'vitest'
import { getEffectiveKeybindingsForAction } from '../../shared/keybindings/effective'
import type { KeybindingActionId, KeybindingOverrides } from '../../shared/keybindings/types'
import { appMenuShortcutHint } from './app-menu-shortcut-hint'
import {
  WINDOW_MENU_MOVE_BACK_ID,
  WINDOW_MENU_MOVE_TAB_ID,
  WINDOW_MENU_MOVE_WORKSPACE_ID,
  createAppWindowMenu,
  type AppWindowMenuState
} from './app-menu-window'

vi.mock('electron', () => ({
  Menu: {
    getApplicationMenu: () => null
  }
}))

vi.mock('../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))

function makeMenuState(): AppWindowMenuState {
  return {
    canMoveWorkspaceToNewWindow: true,
    onMoveWorkspaceToNewWindow: vi.fn(),
    canMoveTabToNewWindow: true,
    onMoveTabToNewWindow: vi.fn(),
    canMoveBackToMainWindow: true,
    onMoveBackToMainWindow: vi.fn(),
    mainWindowFocused: true,
    onFocusMainWindow: vi.fn(),
    secondaryWindows: []
  }
}

function getMoveItems(menu: Electron.MenuItemConstructorOptions) {
  const submenu = Array.isArray(menu.submenu) ? menu.submenu : []
  return {
    moveWorkspace: submenu.find((item) => item.id === WINDOW_MENU_MOVE_WORKSPACE_ID),
    moveTab: submenu.find((item) => item.id === WINDOW_MENU_MOVE_TAB_ID),
    moveBack: submenu.find((item) => item.id === WINDOW_MENU_MOVE_BACK_ID)
  }
}

describe('createAppWindowMenu shortcut hints', () => {
  it('keeps plain labels when shortcutHint is omitted', () => {
    const menu = createAppWindowMenu('Window', true, makeMenuState())
    const { moveWorkspace, moveTab, moveBack } = getMoveItems(menu)

    expect(moveWorkspace).toMatchObject({
      label: 'Move Workspace to New Window',
      enabled: true
    })
    expect(moveWorkspace?.accelerator).toBeUndefined()
    expect(moveWorkspace?.registerAccelerator).toBeUndefined()

    expect(moveTab).toMatchObject({
      label: 'Move Tab to New Window',
      enabled: true
    })
    expect(moveTab?.accelerator).toBeUndefined()

    expect(moveBack).toMatchObject({
      label: 'Move Back to Main Window',
      enabled: true
    })
    expect(moveBack?.accelerator).toBeUndefined()
  })

  it('formats bound shortcuts as tab-delimited labels on macOS and keeps unbound items plain', () => {
    const overrides: KeybindingOverrides = {
      'window.moveWorkspaceToNewWindow': ['Mod+Alt+W'],
      'window.moveBackToMainWindow': ['Mod+Alt+M']
    }
    const hint = (label: string, actionId: KeybindingActionId) =>
      appMenuShortcutHint(
        label,
        getEffectiveKeybindingsForAction(actionId, 'darwin', overrides),
        'darwin'
      )

    const menu = createAppWindowMenu('Window', true, makeMenuState(), hint)
    const { moveWorkspace, moveTab, moveBack } = getMoveItems(menu)

    expect(moveWorkspace?.label).toBe('Move Workspace to New Window\t⌘⌥W')
    expect(moveWorkspace?.accelerator).toBeUndefined()
    expect(moveTab?.label).toBe('Move Tab to New Window')
    expect(moveTab?.accelerator).toBeUndefined()
    expect(moveBack?.label).toBe('Move Back to Main Window\t⌘⌥M')
    expect(moveBack?.accelerator).toBeUndefined()
  })

  it('sets non-registered accelerators on Linux/Windows for bound shortcuts and leaves unbound items plain', () => {
    const overrides: KeybindingOverrides = {
      'window.moveTabToNewWindow': ['Mod+Shift+O']
    }
    const hint = (label: string, actionId: KeybindingActionId) =>
      appMenuShortcutHint(
        label,
        getEffectiveKeybindingsForAction(actionId, 'linux', overrides),
        'linux'
      )

    const menu = createAppWindowMenu('Window', false, makeMenuState(), hint)
    const { moveWorkspace, moveTab, moveBack } = getMoveItems(menu)

    expect(moveWorkspace?.label).toBe('Move Workspace to New Window')
    expect(moveWorkspace?.accelerator).toBeUndefined()
    expect(moveWorkspace?.registerAccelerator).toBeUndefined()

    expect(moveTab?.label).toBe('Move Tab to New Window')
    expect(moveTab?.accelerator).toBe('Ctrl+Shift+O')
    expect(moveTab?.registerAccelerator).toBe(false)

    expect(moveBack?.label).toBe('Move Back to Main Window')
    expect(moveBack?.accelerator).toBeUndefined()
    expect(moveBack?.registerAccelerator).toBeUndefined()
  })
})
