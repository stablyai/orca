import { expect, it } from 'vitest'
import { withFailedPinReverted } from './bot-pin-revert'

const bots = (pins: Record<string, number | undefined>) =>
  Object.entries(pins).map(([id, pinnedAt]) => (pinnedAt === undefined ? { id } : { id, pinnedAt }))

it('puts a failed pin or unpin back, unless a refresh already replaced it', () => {
  // Pin failed and the refresh failed: the shown pin is still the attempted one.
  expect(withFailedPinReverted(bots({ a: 9, b: 3 }), 'a', 9, undefined)).toEqual(
    bots({ a: undefined, b: 3 })
  )
  // Unpin failed: the previous pin comes back.
  expect(withFailedPinReverted(bots({ a: undefined }), 'a', null, 4)).toEqual(bots({ a: 4 }))
  // A refresh already showed the host's pin, or the bot is gone: nothing to undo.
  expect(withFailedPinReverted(bots({ a: 4 }), 'a', 9, 4)).toBeNull()
  expect(withFailedPinReverted(bots({ b: 3 }), 'a', 9, undefined)).toBeNull()
})
