import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import {
  afterGuestCdpViewportWrites,
  runGuestCdpViewportOperation,
  scaleGuestCdpInput,
  setGuestCdpInputScale
} from './guest-cdp-input-scale'

it('uses the last successful viewport transform after pending and rejected writes settle', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity and debugger event subscriptions are used.
  const guest = { debugger: new EventEmitter() } as unknown as WebContents
  setGuestCdpInputScale(guest, 2)
  const input = () =>
    afterGuestCdpViewportWrites(guest, async () =>
      scaleGuestCdpInput(guest, 'Input.dispatchMouseEvent', { x: 10, y: 20 }, undefined)
    )
  let rejectWrite: (reason: Error) => void = () => {}
  const failed = runGuestCdpViewportOperation(
    guest,
    () => new Promise<void>((_resolve, reject) => (rejectWrite = reject))
  )
  await Promise.resolve()
  const first = input()
  const failure = expect(failed).rejects.toThrow('rejected viewport')
  rejectWrite(new Error('rejected viewport'))
  await failure
  expect(await first).toEqual({ x: 20, y: 40 })

  let finishWrite: () => void = () => {}
  const successful = runGuestCdpViewportOperation(
    guest,
    () =>
      new Promise<void>((resolve) => {
        finishWrite = () => {
          setGuestCdpInputScale(guest, 1)
          resolve()
        }
      })
  )
  await Promise.resolve()
  const second = input()
  finishWrite()
  await successful
  expect(await second).toEqual({ x: 10, y: 20 })

  const order: string[] = []
  let release: () => void = () => {}
  const write = runGuestCdpViewportOperation(guest, () => new Promise<void>((r) => (release = r)))
  await Promise.resolve()
  const a = afterGuestCdpViewportWrites(guest, async () => {
    order.push('press')
  })
  const nextWrite = runGuestCdpViewportOperation(guest, async () => {
    order.push('viewport')
  })
  const b = afterGuestCdpViewportWrites(guest, async () => {
    order.push('release')
  })
  release()
  await Promise.all([write, a, nextWrite, b])
  expect(order).toEqual(['press', 'viewport', 'release'])
})
