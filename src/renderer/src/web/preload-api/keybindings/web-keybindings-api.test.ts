// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest'
import { KEYBINDINGS_STORAGE_KEY } from '../web-storage'
import { writeWebKeybindingAction } from './web-keybindings-api'

it('keeps common and platform shortcuts filtered out of the current browser snapshot', () => {
  vi.stubGlobal('navigator', { userAgent: 'Linux' })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    window.localStorage.removeItem(KEYBINDINGS_STORAGE_KEY)
  })
  const action = 'sidebar.sleepingWorkspaces.toggle'
  window.localStorage.setItem(
    KEYBINDINGS_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      keybindings: { [action]: ['Mod+X', 'Ctrl+X H'] },
      platforms: {
        linux: { [action]: [], 'workspace.rename': ['Mod+R', 'Ctrl+R H'] },
        darwin: { 'workspace.rename': ['ctrl+r'] }
      }
    })
  )

  const snapshot = writeWebKeybindingAction('tab.newTerminal', ['Mod+Alt+A'])
  expect(snapshot.commonOverrides[action]).toBeUndefined()
  expect(snapshot.overrides[action]).toEqual([])
  expect(JSON.parse(window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY)!)).toEqual({
    version: 1,
    keybindings: { [action]: ['Mod+X', 'Ctrl+X H'] },
    platforms: {
      linux: {
        [action]: [],
        'workspace.rename': ['Mod+R', 'Ctrl+R H'],
        'tab.newTerminal': ['Mod+Alt+A']
      },
      darwin: { 'workspace.rename': ['ctrl+r'] }
    }
  })
})
