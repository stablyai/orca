import { afterEach, expect, it, vi } from 'vitest'
import { requestBrowserGuestDiscard } from './browser-guest-page-retention'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('settles a missing discard reply on native destruction or the renderer deadline', async () => {
  vi.useFakeTimers()
  const replies: ((discarded: boolean) => void)[] = []
  const acknowledged = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  vi.stubGlobal('window', {
    api: {
      browser: {
        reserveGuestDiscard: () => new Promise<boolean>((resolve) => replies.push(resolve)),
        acknowledgeGuestRemoval: acknowledged
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement only observes DOM events on the guest.
  const guest = new EventTarget() as Electron.WebviewTag

  const first = requestBrowserGuestDiscard('page-a', guest, 1)
  guest.dispatchEvent(new Event('destroyed'))
  expect(await first).toBe(true)
  expect(vi.getTimerCount()).toBe(0)

  const recover = vi.fn()
  const unrelated = requestBrowserGuestDiscard('page-a', guest, 2, undefined, recover)
  guest.dispatchEvent(new Event('destroyed'))
  expect(await unrelated).toBe(false)
  expect(recover).toHaveBeenCalledTimes(1)

  const second = requestBrowserGuestDiscard('page-a', guest, 3)
  vi.advanceTimersByTime(6_000)
  expect(await second).toBe(false)
  replies[2]?.(true)
  expect(await second).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
