import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { scaleGuestCdpInput, submitGuestCdpInputScale } from './guest-cdp-input-scale'

it('preserves the submitted transform across rejection and out-of-order replies', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity and debugger event subscriptions are used.
  const guest = { debugger: new EventEmitter() } as unknown as WebContents
  const write = (scale: number) => {
    const reply = Promise.withResolvers<void>()
    return { ...reply, result: submitGuestCdpInputScale(guest, scale, () => reply.promise) }
  }
  const point = () =>
    scaleGuestCdpInput(guest, 'Input.dispatchMouseEvent', { x: 10, y: 20 }, undefined)
  const [parent, middle, latest] = [write(3), write(4), write(5)]
  middle.reject(new Error('middle'))
  await expect(middle.result).rejects.toThrow('middle')
  parent.resolve()
  await parent.result
  expect(point).toThrow('viewport is changing')
  latest.reject(new Error('latest'))
  await expect(latest.result).rejects.toThrow('latest')
  expect(point()).toEqual({ x: 30, y: 60 })
})
