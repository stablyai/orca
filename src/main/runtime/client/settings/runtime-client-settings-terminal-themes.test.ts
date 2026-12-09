import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { SettingsUpdate } from '../../../../shared/rpc-contract/client-ui/client-settings-params'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT,
  TERMINAL_THEME_NAME_MAX_LENGTH
} from '../../../../shared/terminal-themes/terminal-theme-defaults'
import { lookupTerminalTheme } from '../../../../shared/terminal-themes/terminal-theme-selection'
import { hostMobileTerminalTheme } from '../../session-lifecycle/projection/host-mobile-terminal-theme'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

function createHeadlessSettingsHarness() {
  let stored: GlobalSettings = getDefaultSettings('/home/user')
  const listeners = new Set<(updates: Partial<GlobalSettings>, settings: GlobalSettings) => void>()
  const store = {
    getSettings: () => stored,
    updateSettings: (updates: Partial<GlobalSettings>, options?: { notifyListeners?: boolean }) => {
      stored = { ...stored, ...updates }
      if (options?.notifyListeners) {
        for (const listener of listeners) {
          listener(updates, stored)
        }
      }
      return stored
    },
    onSettingsChanged: (
      listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    ) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    runDurableMutation: vi.fn()
  }
  const controller = new RuntimeClientSettingsController(store, undefined, undefined, () => true)
  return { store, controller }
}

describe('host terminal theme settings over settings.get / settings.update', () => {
  it('accepts, persists, and live-notifies mobile terminal theme subscribers', async () => {
    const { store, controller } = createHeadlessSettingsHarness()
    const onPaletteChanged = vi.fn()
    const readMobileTheme = hostMobileTerminalTheme(store, onPaletteChanged).read

    expect(controller.get()).toMatchObject({
      terminalThemeDark: DEFAULT_TERMINAL_THEME_DARK,
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: true
    })
    expect(readMobileTheme()?.theme.background).toBe('#282c34')

    const parsed = SettingsUpdate.parse({
      terminalThemeDark: 'Dracula',
      terminalThemeLight: 'Solarized Light',
      terminalUseSeparateLightTheme: false
    })
    const updated = await controller.update(parsed)

    expect(updated).toMatchObject({
      terminalThemeDark: 'Dracula',
      terminalThemeLight: 'Solarized Light',
      terminalUseSeparateLightTheme: false
    })
    expect(onPaletteChanged).toHaveBeenCalledTimes(1)
    expect(readMobileTheme()?.theme.background).toBe('#282a36')
  })

  it('omits host terminal theme keys from unrelated settings.update replies while returning all three when any is updated', async () => {
    const { controller } = createHeadlessSettingsHarness()

    const unrelatedReply = await controller.update(
      SettingsUpdate.parse({ worktreeVisibilityDefaults: { external: 'show' } })
    )
    expect(Object.hasOwn(unrelatedReply, 'terminalThemeDark')).toBe(false)
    expect(Object.hasOwn(unrelatedReply, 'terminalThemeLight')).toBe(false)
    expect(Object.hasOwn(unrelatedReply, 'terminalUseSeparateLightTheme')).toBe(false)

    const partialThemeReply = await controller.update(
      SettingsUpdate.parse({ terminalThemeDark: 'Dracula' })
    )
    expect(partialThemeReply).toMatchObject({
      terminalThemeDark: 'Dracula',
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: true
    })

    // settings.get still reports all three keys so upgraded clients detect support.
    expect(controller.get()).toMatchObject({
      terminalThemeDark: 'Dracula',
      terminalThemeLight: DEFAULT_TERMINAL_THEME_LIGHT,
      terminalUseSeparateLightTheme: true
    })
  })

  it('accepts custom/future theme IDs while rejecting oversized or non-string payloads', () => {
    const customId = 'plugin:acme.themes:future-night-v2'
    expect(
      SettingsUpdate.parse({
        terminalThemeDark: customId,
        terminalThemeLight: ''
      })
    ).toEqual({
      terminalThemeDark: customId,
      terminalThemeLight: ''
    })

    expect(
      SettingsUpdate.safeParse({
        terminalThemeDark: 'x'.repeat(TERMINAL_THEME_NAME_MAX_LENGTH + 1)
      }).success
    ).toBe(false)
    expect(SettingsUpdate.safeParse({ terminalThemeLight: 42 }).success).toBe(false)
    expect(SettingsUpdate.safeParse({ terminalUseSeparateLightTheme: 'yes' }).success).toBe(false)
  })

  it('does not resolve Object.prototype keys in the built-in terminal theme catalog', () => {
    expect(lookupTerminalTheme(undefined, 'constructor')).toBeNull()
    expect(lookupTerminalTheme(undefined, 'toString')).toBeNull()
    expect(lookupTerminalTheme(undefined, '__proto__')).toBeNull()
  })
})
