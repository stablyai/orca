import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserGuestIdleDiscardRequest } from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

vi.mock('../../power/awake-clock', () => ({ getSystemAwakeClock: () => ({ now: () => 0 }) }))
vi.mock('../../power/system-power-lifecycle', () => ({
  getSystemPowerState: () => 'awake',
  subscribeSystemPowerLifecycle: () => () => {}
}))

const { createBrowserPageIdleDiscard } = await import('./browser-page-idle-discard')

const MIN = 60_000

describe('urgent discard under memory pressure', () => {
  let critical = false
  let scheduler: ReturnType<typeof createBrowserPageIdleDiscard>
  const sent: BrowserGuestIdleDiscardRequest[] = []
  const hide = (pageId: string, guestId: number) =>
    scheduler.report(
      { browserPageId: pageId, webContentsId: guestId, generation: 1, visible: false },
      7,
      (request) => sent.push(request)
    )

  beforeEach(() => {
    vi.useFakeTimers()
    critical = false
    sent.length = 0
    scheduler = createBrowserPageIdleDiscard({
      now: () => Date.now(),
      awake: () => true,
      subscribe: () => () => {},
      memoryCritical: () => critical
    })
  })
  afterEach(() => {
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('frees only the oldest page hidden 10 minutes, one at a time, and only while memory is critical', () => {
    hide('old', 1)
    vi.advanceTimersByTime(5 * MIN)
    hide('newer', 2)
    vi.advanceTimersByTime(6 * MIN)
    expect(sent).toHaveLength(0)

    critical = true
    vi.advanceTimersByTime(5_000)
    expect(sent.map((request) => request.browserPageId)).toEqual(['old'])
    expect(scheduler.admit('old', 1, sent[0]!.policyToken)).toBe(true)

    // 'newer' has been hidden 6 minutes; pressure alone never frees a page seen that recently.
    scheduler.retired('old', 1)
    scheduler.destroyed('old', 1)
    vi.advanceTimersByTime(3 * MIN)
    expect(sent).toHaveLength(1)

    critical = false
    vi.advanceTimersByTime(2 * MIN)
    expect(sent).toHaveLength(1)
  })

  it('never frees urgently while Memory Saver is off', () => {
    scheduler.configure({ enabled: false, idleMs: 4 * 60 * MIN })
    critical = true
    hide('old', 1)
    vi.advanceTimersByTime(30 * MIN)
    expect(sent).toHaveLength(0)
  })
})
