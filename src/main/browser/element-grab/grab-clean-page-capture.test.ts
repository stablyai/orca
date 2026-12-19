import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { captureCleanGuestPage } from './grab-clean-page-capture'

afterEach(() => vi.useRealTimers())

const image = {
  isEmpty: () => false,
  toDataURL: () => 'data:image/png;base64,AA',
  getSize: () => ({ width: 8, height: 8 })
}
const captured = { dataUrl: 'data:image/png;base64,AA', width: 8, height: 8 }

it('abandons a stalled readback at its deadline, and starts no second readback until it settles', async () => {
  vi.useFakeTimers()
  const readbacks: (() => void)[] = []
  const guest = {
    isDestroyed: () => false,
    capturePage: () =>
      new Promise<typeof image>((resolve) => {
        readbacks.push(() => resolve(image))
      })
  }
  const paint: string[] = []
  const holdPaint = (): (() => void) => {
    paint.push('hold')
    return () => paint.push('release')
  }

  const stalled = captureCleanGuestPage(guest, new AbortController().signal, holdPaint, 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(stalled).resolves.toBeNull()
  // Draw gives up, but paint stays held while the native readback is still in flight.
  expect(paint).toEqual(['hold'])

  // The abandoned readback still owns the guest's capture lane: the next Draw waits, then gives up.
  const second = captureCleanGuestPage(guest, new AbortController().signal, holdPaint, 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(second).resolves.toBeNull()
  expect(readbacks).toHaveLength(1)
  expect(paint).toEqual(['hold', 'hold', 'release'])

  readbacks[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(paint).toEqual(['hold', 'hold', 'release', 'release'])
  const next = captureCleanGuestPage(guest, new AbortController().signal, holdPaint, 1_000)
  await vi.advanceTimersByTimeAsync(0)
  readbacks[1]()
  await expect(next).resolves.toEqual(captured)
})

it('keeps the guest paintable after its deadline until an abandoned readback settles', async () => {
  vi.useFakeTimers()
  const readbacks: (() => void)[] = []
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    capturePage: () =>
      new Promise<typeof image>((resolve) => {
        readbacks.push(() => resolve(image))
      })
  })
  const paint: string[] = []
  const holdPaint = (): (() => void) => {
    paint.push('hold')
    return () => paint.push('release')
  }

  const stalled = captureCleanGuestPage(guest, new AbortController().signal, holdPaint, 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(stalled).resolves.toBeNull()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(paint).toEqual(['hold'])
  expect(guest.listenerCount('destroyed')).toBe(1)

  readbacks[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(paint).toEqual(['hold', 'release'])
  expect(guest.listenerCount('destroyed')).toBe(0)
})

it('releases an abandoned readback paint hold when its guest is destroyed', async () => {
  vi.useFakeTimers()
  const readbacks: (() => void)[] = []
  let destroyed = false
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    capturePage: () =>
      new Promise<typeof image>((resolve) => {
        readbacks.push(() => resolve(image))
      })
  })
  const paint: string[] = []
  const holdPaint = (): (() => void) => {
    paint.push('hold')
    return () => paint.push('release')
  }

  const stalled = captureCleanGuestPage(guest, new AbortController().signal, holdPaint, 1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(stalled).resolves.toBeNull()
  expect(paint).toEqual(['hold'])

  // Electron may leave the native capture promise pending after the guest is gone.
  destroyed = true
  guest.emit('destroyed')
  expect(paint).toEqual(['hold', 'release'])

  readbacks[0]()
  await vi.advanceTimersByTimeAsync(0)
  expect(paint).toEqual(['hold', 'release'])
})

it('lets exactly one of two waiting Draws submit when the lane frees, then the other', async () => {
  vi.useFakeTimers()
  const readbacks: (() => void)[] = []
  const guest = {
    isDestroyed: () => false,
    capturePage: () =>
      new Promise<typeof image>((resolve) => {
        readbacks.push(() => resolve(image))
      })
  }
  const draw = (deadlineMs: number): ReturnType<typeof captureCleanGuestPage> =>
    captureCleanGuestPage(guest, new AbortController().signal, () => () => {}, deadlineMs)

  // One native readback is held (its Draw gave up); two more Draws wait behind it on the same guest.
  const abandoned = draw(1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  await expect(abandoned).resolves.toBeNull()
  const first = draw(10_000)
  const second = draw(10_000)
  await vi.advanceTimersByTimeAsync(10)
  expect(readbacks).toHaveLength(1)

  // Both are woken together; exactly one submits and the other waits again.
  readbacks[0]()
  await vi.advanceTimersByTimeAsync(10)
  expect(readbacks).toHaveLength(2)

  readbacks[1]()
  await vi.advanceTimersByTimeAsync(10)
  expect(readbacks).toHaveLength(3)
  readbacks[2]()
  await expect(first).resolves.toEqual(captured)
  await expect(second).resolves.toEqual(captured)
})

it('leaves the guest usable for the next Draw when taking the paint lease fails', async () => {
  const guest = { isDestroyed: () => false, capturePage: () => Promise.resolve(image) }
  await expect(
    captureCleanGuestPage(guest, new AbortController().signal, () => {
      throw new Error('parent renderer lease failed')
    })
  ).resolves.toBeNull()
  await expect(
    captureCleanGuestPage(guest, new AbortController().signal, () => () => {})
  ).resolves.toEqual(captured)
})
