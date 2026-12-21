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
  await submitGuestCdpInputScale(guest, 2, async () => {})
  const rejected = write(-1)
  expect(point).toThrow('viewport is changing')
  expect(() =>
    scaleGuestCdpInput(
      guest,
      'Input.dispatchMouseEvent',
      { type: 'mouseReleased', x: 10, y: 20 },
      undefined
    )
  ).toThrow('viewport is changing')
  expect(
    scaleGuestCdpInput(
      guest,
      'Input.dispatchMouseEvent',
      {
        type: 'mouseReleased',
        x: -1,
        y: -1,
        button: 'none',
        clickCount: 0,
        buttons: 2
      },
      undefined
    )
  ).toEqual({ type: 'mouseReleased', x: -1, y: -1, button: 'none', buttons: 2, clickCount: 0 })
  const failure = expect(rejected.result).rejects.toThrow('rejected viewport')
  rejected.reject(new Error('rejected viewport'))
  await failure
  expect(point()).toEqual({ x: 20, y: 40 })

  const stale = write(3)
  await submitGuestCdpInputScale(guest, 1, async () => {})
  stale.resolve()
  await stale.result
  expect(point()).toEqual({ x: 10, y: 20 })
  const staleFailure = write(3)
  const failedLate = expect(staleFailure.result).rejects.toThrow('late rejection')
  await submitGuestCdpInputScale(guest, 2, async () => {})
  staleFailure.reject(new Error('late rejection'))
  await failedLate
  expect(point()).toEqual({ x: 20, y: 40 })

  const parent = write(3),
    middle = write(4),
    latest = write(5)
  const middleFailure = expect(middle.result).rejects.toThrow('middle')
  const latestFailure = expect(latest.result).rejects.toThrow('latest')
  middle.reject(new Error('middle'))
  await middleFailure
  parent.resolve()
  await parent.result
  latest.reject(new Error('latest'))
  await latestFailure
  expect(point()).toEqual({ x: 30, y: 60 })
})
