import { describe, expect, it } from 'vitest'
import { shadowedKeybindingTitles } from './plugin-keybinding-conflicts'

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
})
