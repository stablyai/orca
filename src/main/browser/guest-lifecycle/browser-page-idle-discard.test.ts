import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserGuestIdleDiscardRequest } from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import type { SystemMemoryLevel } from '../../memory/system-memory-pressure'

vi.mock('../../power/awake-clock', () => ({ getSystemAwakeClock: () => ({ now: () => 0 }) }))
vi.mock('../../power/system-power-lifecycle', () => ({
  getSystemPowerState: () => 'awake',
  subscribeSystemPowerLifecycle: () => () => {}
}))

const { createBrowserPageIdleDiscard } = await import('./browser-page-idle-discard')

const MIN = 60_000
const HOUR = 60 * MIN

describe('urgent discard under memory pressure', () => {
  let level: SystemMemoryLevel = 'none'
  let reads = 0
  let scheduler: ReturnType<typeof createBrowserPageIdleDiscard>
  const sent: BrowserGuestIdleDiscardRequest[] = []
  const report = (pageId: string, guestId: number, visible: boolean, generation = 1) =>
    scheduler.report(
      { browserPageId: pageId, webContentsId: guestId, generation, visible },
      7,
      (request) => sent.push(request)
    )
  const sentIds = () => sent.map((request) => request.browserPageId)
  // A visible page's report: an ordinary scheduler event that never makes a candidate.
  let ticks = 0
  const tick = () => report('visible', 99, true, ++ticks)

  beforeEach(() => {
    vi.useFakeTimers()
    level = 'none'
    reads = 0
    ticks = 0
    sent.length = 0
    scheduler = createBrowserPageIdleDiscard({
      now: () => Date.now(),
      awake: () => true,
      subscribe: () => () => {},
      memoryLevel: () => {
        reads += 1
        return level
      }
    })
  })
  afterEach(() => {
    scheduler.dispose()
    vi.useRealTimers()
  })

  it('frees only the oldest page hidden 10 minutes, and only while memory is critical', () => {
    report('old', 1, false)
    vi.advanceTimersByTime(5 * MIN)
    report('newer', 2, false)
    vi.advanceTimersByTime(6 * MIN)
    expect(sent).toHaveLength(0)

    level = 'critical'
    tick()
    expect(sentIds()).toEqual(['old'])
    expect(scheduler.admit('old', 1, sent[0]!.policyToken)).toBe(true)

    // 'newer' has been hidden under 10 minutes; pressure alone never frees a page seen that recently.
    scheduler.retired('old', 1)
    scheduler.destroyed('old', 1)
    vi.advanceTimersByTime(2 * MIN)
    expect(sentIds()).toEqual(['old'])
    level = 'none'
    vi.advanceTimersByTime(5 * MIN)
    tick()
    expect(sentIds()).toEqual(['old'])
  })

  it('keeps the normal Memory Saver free for a page that refused an urgent one', () => {
    report('page', 1, false)
    level = 'critical'
    vi.advanceTimersByTime(11 * MIN)
    tick()
    expect(sentIds()).toEqual(['page'])
    scheduler.refuse('page', 1, sent[0]!.policyToken)

    // Refused pages aren't asked again under pressure, but still get their 4-hour attempt.
    vi.advanceTimersByTime(HOUR)
    expect(sentIds()).toEqual(['page'])
    level = 'none'
    vi.advanceTimersByTime(3 * HOUR)
    expect(sentIds()).toEqual(['page', 'page'])
    expect(scheduler.admit('page', 1, sent[1]!.policyToken)).toBe(true)
  })

  it('frees under pressure even while other pages keep changing visibility', () => {
    report('old', 1, false)
    vi.advanceTimersByTime(11 * MIN)
    level = 'critical'
    for (let step = 0; step < 30; step++) {
      report('busy', 2, step % 2 === 0, step + 1)
      vi.advanceTimersByTime(3_000)
    }
    expect(sentIds()).toContain('old')
  })

  it('refuses an urgent free whose pressure cleared before admission', () => {
    report('page', 1, false)
    level = 'critical'
    vi.advanceTimersByTime(11 * MIN)
    tick()
    expect(sentIds()).toEqual(['page'])
    level = 'none'
    expect(scheduler.admit('page', 1, sent[0]!.policyToken)).toBe(false)
  })

  it('adds no wakeups or memory reads while memory is healthy and nothing happens', () => {
    for (let page = 0; page < 300; page++) {
      report(`page-${page}`, page + 1, false)
    }
    vi.advanceTimersByTime(4 * HOUR - MIN)
    expect(reads).toBe(0)
    expect(sent).toHaveLength(0)

    // Below the moderate line a timer polls every 5 seconds, and stops once memory recovers.
    level = 'moderate'
    tick()
    expect(reads).toBe(1)
    vi.advanceTimersByTime(30_000)
    expect(reads).toBe(7)
    level = 'none'
    vi.advanceTimersByTime(30_000)
    expect(reads).toBe(8)
  })
})
