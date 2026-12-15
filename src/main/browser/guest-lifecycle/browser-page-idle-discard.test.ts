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
  // The app's periodic memory sample, which urgent freeing shares instead of owning a timer.
  let sample = () => {}
  const tick = () => sample()

  beforeEach(() => {
    vi.useFakeTimers()
    level = 'none'
    reads = 0
    sent.length = 0
    scheduler = createBrowserPageIdleDiscard({
      now: () => Date.now(),
      awake: () => true,
      subscribe: () => () => {},
      memoryLevel: () => {
        reads += 1
        return level
      },
      subscribeMemorySamples: (listener) => {
        sample = listener
        return () => {}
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
    tick()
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
    tick()
    expect(sentIds()).toEqual(['page'])
    level = 'none'
    vi.advanceTimersByTime(3 * HOUR)
    expect(sentIds()).toEqual(['page', 'page'])
    expect(scheduler.admit('page', 1, sent[1]!.policyToken)).toBe(true)
  })

  it('asks again for a page whose refusal was lifted, not only after it is shown again', () => {
    report('page', 1, false)
    vi.advanceTimersByTime(4 * HOUR)
    expect(sentIds()).toEqual(['page'])
    scheduler.refuse('page', 1, sent[0]!.policyToken)
    vi.advanceTimersByTime(4 * HOUR)
    expect(sentIds()).toEqual(['page'])

    scheduler.rearm('page')
    vi.advanceTimersByTime(0)
    expect(sentIds()).toEqual(['page', 'page'])
    expect(scheduler.admit('page', 1, sent[1]!.policyToken)).toBe(true)
  })

  it('lets urgent freeing ask again once a refusal was lifted', () => {
    report('page', 1, false)
    level = 'critical'
    vi.advanceTimersByTime(11 * MIN)
    tick()
    scheduler.refuse('page', 1, sent[0]!.policyToken)
    tick()
    expect(sentIds()).toEqual(['page'])

    scheduler.rearm('page')
    tick()
    expect(sentIds()).toEqual(['page', 'page'])
  })

  it('asks again when the refusal lands after the protection was already lifted', () => {
    report('page', 1, false)
    vi.advanceTimersByTime(4 * HOUR)
    scheduler.rearm('page')
    vi.advanceTimersByTime(0)
    expect(sentIds()).toEqual(['page'])

    scheduler.refuse('page', 1, sent[0]!.policyToken)
    vi.advanceTimersByTime(0)
    expect(sentIds()).toEqual(['page', 'page'])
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

  it('owns no timer and reads memory only on the shared sample while a page could be freed', () => {
    tick()
    expect(reads).toBe(0)
    for (let page = 0; page < 300; page++) {
      report(`page-${page}`, page + 1, false)
    }
    const timers = vi.getTimerCount()
    level = 'moderate'
    for (let step = 0; step < 6; step++) {
      tick()
      vi.advanceTimersByTime(10_000)
    }
    expect(reads).toBe(6)
    expect(sent).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(timers)
  })

  it('never lets a late duplicate refusal of an urgent free settle the normal attempt after it', () => {
    report('page', 1, false)
    vi.advanceTimersByTime(4 * HOUR - 30_000)
    level = 'critical'
    tick()
    expect(sentIds()).toEqual(['page'])
    const urgentToken = sent[0]!.policyToken
    scheduler.refuse('page', 1, urgentToken)
    vi.advanceTimersByTime(MIN)
    expect(sentIds()).toEqual(['page', 'page'])
    // Main and the renderer each refuse; the renderer's copy arrives after the normal request went out.
    scheduler.refuse('page', 1, urgentToken)
    expect(scheduler.admit('page', 1, sent[1]!.policyToken)).toBe(true)
  })

  it('trims oldest hidden pages (>=10m) above the soft live-page budget while respecting Memory Saver opt-out', () => {
    for (let i = 0; i < 33; i += 1) {
      report(`soft-${i}`, i + 1, false)
      vi.advanceTimersByTime(1_000)
    }
    vi.advanceTimersByTime(10 * MIN)

    // Opt-out disables soft-cap trimming completely.
    scheduler.configure({ enabled: false, idleMs: 4 * HOUR })
    tick()
    expect(sent).toHaveLength(0)

    scheduler.configure({ enabled: true, idleMs: 4 * HOUR })
    tick()
    expect(sentIds()).toEqual(['soft-0'])
    expect(scheduler.admit('soft-0', 1, sent[0]!.policyToken)).toBe(true)

    // Once count drops back within the 32-page per-renderer soft budget, trimming stops at healthy memory.
    scheduler.retired('soft-0', 1)
    scheduler.destroyed('soft-0', 1)
    tick()
    expect(sentIds()).toEqual(['soft-0'])
  })
})
