import { expect, it } from 'vitest'
import { resolveWindowShortcutAction } from '#shared/keybindings/window-shortcut-policy'
import { GuestShortcutSequence } from './browser-guest-shortcut-sequence'

const overrides = {
  'app.settings': ['Mod+K S', 'Mod+Comma'],
  'tab.close': ['Mod+K W'],
  'tab.newTerminal': ['Mod+K T N'],
  'terminal.clear': ['Mod+K C'],
  'floatingTerminal.toggle': ['Mod+K F']
}
const page = {
  browserTabId: 'browser-1',
  resolveRenderer: () => null,
  getKeybindings: () => overrides
}
const prefix = { control: true, key: 'k' }

it('routes guest app and tab sequences without claiming terminal, inactive or single chords', () => {
  const sequence = new GuestShortcutSequence('linux')
  const single = { control: true, key: ',', code: 'Comma' }
  expect(sequence.step(page, single, overrides)).toEqual({ type: 'pass' })
  expect(resolveWindowShortcutAction(single, 'linux', overrides)).toEqual({ type: 'openSettings' })
  const first = sequence.step(page, prefix, overrides)
  expect(first).toMatchObject({
    type: 'pending',
    snapshot: {
      hints: [
        { kind: 'action', actionId: 'app.settings' },
        { kind: 'prefix', chord: 'T' },
        { kind: 'action', actionId: 'tab.close' }
      ]
    }
  })
  expect(sequence.step(page, { key: 's' }, overrides)).toMatchObject({
    type: 'matched',
    actionId: 'app.settings'
  })
})

it('rejects delayed or unoffered hint selections and clears only the last guest prefix', () => {
  const sequence = new GuestShortcutSequence('linux')
  const first = sequence.step(page, prefix, overrides)
  const second = sequence.step(page, { key: 't' }, overrides)
  if (first.type !== 'pending' || second.type !== 'pending') {
    throw new Error('Expected two pending prefixes')
  }
  expect(sequence.resolveHint(page, first.token, 'tab.close')).toEqual({ type: 'pass' })
  expect(sequence.resolveHint(page, second.token, 'tab.close')).toEqual({ type: 'cancelled' })
  expect(sequence.resolveHint(page, second.token, 'tab.newTerminal')).toEqual({
    type: 'matched',
    actionId: 'tab.newTerminal'
  })
  expect(sequence.reset()).toEqual({ type: 'clear', token: second.token })
  expect(sequence.resolveHint(page, second.token, 'tab.newTerminal')).toEqual({ type: 'pass' })
  expect(sequence.step(page, { key: 'n' }, overrides)).toEqual({ type: 'pass' })
})
