import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { guestOwner, submitGuestCdpInputScale } from './guest-cdp-input-scale'

it('clears the scale without throwing when the debugger detaches from a destroyed guest', async () => {
  const dbg = new EventEmitter()
  let destroyed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guest-cdp-input-scale reads only isDestroyed and debugger on these paths.
  const guest = {
    isDestroyed: () => destroyed,
    get debugger() {
      if (destroyed) {
        throw new TypeError('Object has been destroyed')
      }
      return dbg
    }
  } as unknown as WebContents
  const owner = {}
  await submitGuestCdpInputScale(guest, 1, async () => undefined, owner)
  expect(guestOwner(guest)).toBe(owner)

  destroyed = true

  expect(() => dbg.emit('detach')).not.toThrow()
  expect(guestOwner(guest)).toBeUndefined()
})
