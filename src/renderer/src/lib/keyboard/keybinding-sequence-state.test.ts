import { expect, it } from 'vitest'
import {
  collectActiveKeybindingSequences,
  KeybindingSequenceMatcher
} from '#shared/keybindings/sequence-matcher'
import {
  applyGuestShortcutSequence,
  getPendingKeybindingSequenceContext
} from './keybinding-sequence-state'

it('keeps a new guest prefix when a previous guest clears its pending sequence', () => {
  const entries = collectActiveKeybindingSequences({
    platform: 'darwin',
    overrides: { 'tab.close': ['Mod+K W'] }
  })
  const prefix = new KeybindingSequenceMatcher().step(
    { meta: true, key: 'k' },
    entries,
    'darwin',
    'browser'
  )
  if (prefix.type !== 'pending') {
    throw new Error('Expected a pending close sequence')
  }
  applyGuestShortcutSequence({ ...prefix, token: 1 })
  applyGuestShortcutSequence({ ...prefix, token: 2 })
  applyGuestShortcutSequence({ type: 'clear', token: 1 })
  expect(getPendingKeybindingSequenceContext().guestToken).toBe(2)
  applyGuestShortcutSequence({ type: 'clear', token: 2 })
  expect(getPendingKeybindingSequenceContext().guestToken).toBeUndefined()
})
