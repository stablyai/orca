// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { KEYBINDINGS_STORAGE_KEY } from '../web-storage'
import { getWebKeybindingSnapshot, writeWebKeybindingAction } from './web-keybindings-api'

afterEach(() => {
  window.localStorage.removeItem(KEYBINDINGS_STORAGE_KEY)
  vi.restoreAllMocks()
})

it('retains the reserved macOS chord and saves a nonconflicting alternative in web storage', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  const action = 'chat.toggleCodexPlanMode'
  window.localStorage.setItem(
    KEYBINDINGS_STORAGE_KEY,
    JSON.stringify({ version: 1, keybindings: { [action]: ['Mod+V'] } })
  )
  expect(getWebKeybindingSnapshot().overrides[action]).toEqual(['Mod+V'])
  expect(writeWebKeybindingAction(action, ['Mod+V', 'Shift+Tab']).overrides[action]).toEqual([
    'Mod+V',
    'Shift+Tab'
  ])
  expect(getWebKeybindingSnapshot().overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
  const persisted = window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY)
  expect(() => writeWebKeybindingAction(action, ['Cmd+V', 'Shift+Tab'])).toThrow(
    /reserved for Paste/
  )
  expect(() => writeWebKeybindingAction(action, ['Mod+V', 'Mod+D'])).toThrow(
    /conflicts with .*Split pane right/i
  )
  expect(() => writeWebKeybindingAction(action, ['DoubleTap+Alt'])).toThrow(
    /Double-tap modifier shortcuts are not supported/
  )
  expect(getWebKeybindingSnapshot().overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
  expect(window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY)).toBe(persisted)
})
