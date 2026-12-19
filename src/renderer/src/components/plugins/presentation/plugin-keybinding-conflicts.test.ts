import { describe, expect, it } from 'vitest'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import {
  conflictingPluginShortcuts,
  effectivePluginCommandShortcutKeys,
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

  it('checks every declared chord, not just the first', () => {
    const actionId = pluginCommandKeybindingActionId('example.test-runner', 'run')
    const effective = effectivePluginCommandShortcutKeys(['Mod+Shift+P', 'Mod+Alt+N'], actionId, {})
    expect(effective).toEqual(['Mod+Shift+P', 'Mod+Alt+N'])
    const shadowed = [
      ...new Set(effective.flatMap((key) => shadowedKeybindingTitles(key, 'darwin', {}, [])))
    ]
    expect(shadowed).toContain('New thread in bot group room')
    expect(effectivePluginCommandShortcutKeys(['Mod+Alt+N', 'Mod+Alt+N'], actionId, {})).toEqual([
      'Mod+Alt+N'
    ])
  })

  it('resolves a saved override for a command with no declared chord, and stays unbound without one', () => {
    const actionId = pluginCommandKeybindingActionId('example.test-runner', 'run')
    expect(effectivePluginCommandShortcutKeys([], actionId, { [actionId]: ['Mod+Alt+N'] })).toEqual(
      ['Mod+Alt+N']
    )
    expect(
      effectivePluginCommandShortcutKeys([], actionId, { [actionId]: ['Mod+Alt+N', 'Mod+Alt+N'] })
    ).toEqual(['Mod+Alt+N'])
    expect(effectivePluginCommandShortcutKeys([], actionId, { [actionId]: [] })).toEqual([])
    expect(effectivePluginCommandShortcutKeys([], actionId, {})).toEqual([])
    expect(
      effectivePluginCommandShortcutKeys([], undefined, { [actionId]: ['Mod+Alt+N'] })
    ).toEqual([])
    const conflicts = conflictingPluginShortcuts(
      [{ key: 'Mod+Alt+N', command: 'Run', actionId }],
      'darwin',
      { [actionId]: ['Mod+Alt+N'] },
      []
    )
    expect(conflicts).toEqual([
      {
        key: 'Mod+Alt+N',
        command: 'Run',
        replaced: expect.arrayContaining(['New thread in bot group room'])
      }
    ])
  })
})
