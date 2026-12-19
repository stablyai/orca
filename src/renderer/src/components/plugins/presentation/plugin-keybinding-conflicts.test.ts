import { describe, expect, it } from 'vitest'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import {
  conflictingPluginShortcuts,
  effectivePluginShortcutKeys,
  shadowedKeybindingTitles
} from './plugin-keybinding-conflicts'

describe('shadowedKeybindingTitles', () => {
  it('names a room-scoped action a global plugin chord would replace', () => {
    expect(shadowedKeybindingTitles('Mod+Alt+N', 'darwin', {}, [])).toEqual(
      expect.arrayContaining(['New thread in bot group room'])
    )
  })

  it('follows overrides and only warns where the room shortcut is active', () => {
    expect(shadowedKeybindingTitles('Mod+Alt+N', 'linux', {}, [])).not.toContain(
      'New thread in bot group room'
    )
    expect(
      shadowedKeybindingTitles('Mod+Alt+N', 'darwin', { 'botGroup.newThread': ['Mod+Alt+J'] }, [])
    ).not.toContain('New thread in bot group room')
    expect(
      shadowedKeybindingTitles('Mod+Alt+J', 'darwin', { 'botGroup.newThread': ['Mod+Alt+J'] }, [])
    ).toContain('New thread in bot group room')
  })

  it('names the room shortcut for a saved override that replaces the declared plugin chord', () => {
    const actionId = pluginCommandKeybindingActionId('example.test-runner', 'run')
    const shortcut = { key: 'Mod+Shift+P', command: 'Run', actionId }
    const overrides = { [actionId]: ['Mod+Alt+N'] }

    expect(effectivePluginShortcutKeys(shortcut, overrides)).toEqual(['Mod+Alt+N'])
    expect(shadowedKeybindingTitles('Mod+Shift+P', 'darwin', overrides, [])).not.toContain(
      'New thread in bot group room'
    )
    const replaced = effectivePluginShortcutKeys(shortcut, overrides).flatMap((key) =>
      shadowedKeybindingTitles(key, 'darwin', overrides, [])
    )
    expect(replaced).toContain('New thread in bot group room')

    expect(effectivePluginShortcutKeys(shortcut, {})).toEqual(['Mod+Shift+P'])
    expect(effectivePluginShortcutKeys(shortcut, { [actionId]: [] })).toEqual([])

    const conflicts = conflictingPluginShortcuts(
      [shortcut, { key: 'Mod+Shift+O', command: 'Run', actionId }],
      'darwin',
      overrides,
      []
    )
    expect(conflicts).toEqual([
      {
        key: 'Mod+Alt+N',
        command: 'Run',
        replaced: expect.arrayContaining(['New thread in bot group room'])
      }
    ])
    expect(conflictingPluginShortcuts([shortcut], 'darwin', {}, [])).toEqual([])
  })
})
