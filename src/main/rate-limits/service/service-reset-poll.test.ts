import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as Lifecycle from './service-window-lifecycle'
import { RateLimitService } from './rate-limit-service'

vi.mock('./service-window-lifecycle', async (original) => ({
  ...(await original<typeof Lifecycle>()),
  readPersistedCredentialFlags: async () => ({})
}))

const start = Date.parse('2026-11-22T12:00:00Z')
const minute = 60_000

class UsageFixture extends RateLimitService {
  readonly reads: string[] = []
  ends = [6 * minute, 6 * minute, 21 * minute]
  hold = 0
  moving = false
  pendingRead?: Promise<void>

  private read() {
    const now = Date.now()
    const buckets = this.ends.map((end, i) => ({
      name: String(i),
      usedPercent: 70,
      windowMinutes: 300,
      resetsAt: (this.moving ? now : start) + end,
      resetDescription: null
    }))
    this.state.codex = {
      provider: 'codex',
      status: 'ok',
      updatedAt: now,
      session: null,
      weekly: null,
      error: null,
      buckets,
      usageMetadata: { retryAtMs: this.hold }
    }
  }

  protected override async runFetchAllCycle(): Promise<void> {
    this.reads.push('regular')
    this.read()
    if (this.state.codex && this.isProviderUsageEnabled('gemini')) {
      this.state.gemini = { ...this.state.codex, provider: 'gemini' }
    }
  }

  protected override async runFetchCodexOnlyCycle(): Promise<void> {
    this.reads.push('codex')
    await this.pendingRead
    this.read()
  }
}

let service: UsageFixture
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  service = new UsageFixture()
  service.setProviderUsagePolicyResolver((p) =>
    p === 'codex' || p === 'gemini' ? 'enabled' : 'disabled'
  )
})
afterEach(() => {
  service.stop()
  vi.useRealTimers()
})

it('coalesces simultaneous buckets, ignores the old period and keeps the original poll cadence', async () => {
  let focused = true
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => focused,
    webContents: { send: () => {} }
  })
  service.setProviderUsagePolicyResolver((p) => (p === 'codex' ? 'enabled' : 'disabled'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach only uses the window methods above.
  service.attach(win as unknown as BrowserWindow)
  service.start()
  await vi.advanceTimersByTimeAsync(6 * minute + 14_999)
  expect(service.reads).toEqual(['regular'])
  await vi.advanceTimersByTimeAsync(1)
  expect(service.reads).toEqual(['regular', 'codex'])
  focused = false
  win.emit('blur')
  focused = true
  win.emit('focus')
  service.addUsageViewer()
  service.addUsageViewer()
  await vi.advanceTimersByTimeAsync(9 * minute - 15_001)
  expect(service.reads).toEqual(['regular', 'codex'])
  await vi.advanceTimersByTimeAsync(1)
  expect(service.reads).toEqual(['regular', 'codex', 'regular'])
  await vi.advanceTimersByTimeAsync(6 * minute + 15_000)
  expect(service.reads).toEqual(['regular', 'codex', 'regular', 'codex'])
})

it('allows the next reset after a regular poll queued behind a slow read', async () => {
  const slow = Promise.withResolvers<void>()
  service.pendingRead = slow.promise
  service.addUsageViewer()
  service.start()
  await vi.advanceTimersByTimeAsync(15 * minute + 1)
  expect(service.reads).toEqual(['regular', 'codex'])
  slow.resolve()
  await vi.advanceTimersByTimeAsync(7 * minute)
  expect(service.reads).toEqual(['regular', 'codex', 'regular', 'codex'])
})

it.each(['switch', 'disable'])(
  'drops the prior deadline on %s before reading the next account',
  async (change) => {
    service.addUsageViewer()
    service.start()
    await vi.advanceTimersByTimeAsync(5 * minute)
    if (change === 'switch') {
      await service.refreshForCodexAccountChange('old', undefined, { skipFetch: true })
    } else {
      service.setProviderUsagePolicyResolver(() => 'disabled')
    }
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(service.reads).toEqual(['regular'])
    if (change === 'disable') {
      service.setProviderUsagePolicyResolver((p) => (p === 'codex' ? 'enabled' : 'disabled'))
    }
    await vi.advanceTimersByTimeAsync(14 * minute + 15_000)
    expect(service.reads.at(-1)).toBe('codex')
  }
)

it('covers a missed reset once when watched again and waits out Retry-After', async () => {
  service.hold = start + 9 * minute
  const release = service.addUsageViewer()
  service.start()
  await vi.advanceTimersByTimeAsync(minute)
  release()
  await vi.advanceTimersByTimeAsync(7 * minute)
  service.addUsageViewer()
  await vi.advanceTimersByTimeAsync(minute - 1)
  expect(service.reads).toEqual(['regular'])
  await vi.advanceTimersByTimeAsync(1)
  expect(service.reads).toEqual(['regular', 'codex'])
})

it('bounds a moving near reset to one check per poll and leaves rolling five-hour windows alone', async () => {
  service.ends = [1000]
  service.moving = true
  service.addUsageViewer()
  service.start()
  await vi.advanceTimersByTimeAsync(5 * minute - 1)
  expect(service.reads).toEqual(['regular'])
  await vi.advanceTimersByTimeAsync(1)
  expect(service.reads).toEqual(['regular', 'codex'])
  service.ends = [300 * minute]
  await vi.advanceTimersByTimeAsync(355 * minute)
  expect(service.reads).toEqual(['regular', 'codex', ...Array(24).fill('regular')])
})
