import { afterEach, expect, it, vi } from 'vitest'
import { consumePendingNativePaste, sendAppMenuPasteRequest } from './app-menu-paste-request'

afterEach(() => {
  vi.useRealTimers()
})

it('grants one unexpired native paste to the renderer main asked to paste', () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const popout = { send: vi.fn() }
  const other = { send: vi.fn() }
  expect(consumePendingNativePaste(popout)).toBe(false)

  sendAppMenuPasteRequest(popout)
  expect(popout.send).toHaveBeenCalledWith('ui:appMenuPaste')
  expect(consumePendingNativePaste(other)).toBe(false)
  expect(consumePendingNativePaste(popout)).toBe(true)
  expect(consumePendingNativePaste(popout)).toBe(false)

  sendAppMenuPasteRequest(popout)
  vi.advanceTimersByTime(10_001)
  expect(consumePendingNativePaste(popout)).toBe(false)
})
