import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: vi.fn() }))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const POLL_MS = 15 * 60 * 1000

// Guard #61076: the usage poll interval must not wake the main process while nobody watches usage.
it('arms the poll interval only while the window is focused or a usage viewer is attached', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2026-12-08T12:00:00Z'))
  vi.mocked(fetchKimiRateLimits).mockImplementation(async () => ({
    provider: 'kimi',
    session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }))
  const service = new RateLimitService()
  // Kimi is never gated, so it is the only provider a poll reads.
  service.setProviderUsagePolicyResolver(() => 'disabled')
  let focused = false
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => focused,
    webContents: { send: () => {} }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only the window methods above.
  service.attach(window as unknown as BrowserWindow)
  service.start({ fetchImmediately: false })

  try {
    // Unfocused with no viewer: nothing stays scheduled, so idle hours cost no wakeups.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(3 * POLL_MS)
    expect(fetchKimiRateLimits).toHaveBeenCalledTimes(0)

    focused = true
    window.emit('focus')
    await vi.waitFor(() => expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1))
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(fetchKimiRateLimits).toHaveBeenCalledTimes(2)

    focused = false
    window.emit('blur')
    expect(vi.getTimerCount()).toBe(0)

    // A paired client's usage stream keeps polling without a focused window.
    const release = service.addUsageViewer()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(fetchKimiRateLimits).toHaveBeenCalledTimes(3)

    release()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(3 * POLL_MS)
    expect(fetchKimiRateLimits).toHaveBeenCalledTimes(3)
  } finally {
    service.stop()
    vi.useRealTimers()
  }
})
