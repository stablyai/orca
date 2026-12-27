import { expect, it } from 'vitest'
import {
  collectActiveKeybindingSequences,
  KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
import { terminalSequenceAction } from './terminal-shortcut-policy'

it('matches pane navigation in a chat cover without claiming sequences for the hidden buffer', () => {
  const entries = collectActiveKeybindingSequences({
    platform: 'linux',
    overrides: {
      'terminal.focusNextPane': ['Mod+K N'],
      'terminal.focusPreviousPane': ['Mod+K P'],
      'terminal.search': ['Mod+K S'],
      'terminal.selectAll': ['Mod+K A'],
      'terminal.clear': ['Mod+K C']
    },
    isActionActive: (id) => terminalSequenceAction(id, 'chat') !== undefined
  })
  const matcher = new KeybindingSequenceMatcher()
  const prefix = { control: true, key: 'k' }
  expect(matcher.step(prefix, entries, 'linux', 'app')).toMatchObject({
    type: 'pending',
    snapshot: { hints: [{ chord: 'N' }, { chord: 'P' }] }
  })
  expect(matcher.step({ key: 'n' }, entries, 'linux', 'app')).toMatchObject({
    type: 'matched',
    actionId: 'terminal.focusNextPane'
  })
  matcher.step(prefix, entries, 'linux', 'app')
  expect(matcher.step({ key: 'c' }, entries, 'linux', 'app').type).toBe('cancelled')
})
