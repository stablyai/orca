// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  canShowPerfNotice,
  pickLeastRecentlyShownPerfNotice,
  recordPerfNoticeShown
} from './perf-notice-ledger'

const DAY = 24 * 60 * 60_000
// Fixed timestamp well past module load's launch quiet window (year 2033).
const AFTER_QUIET = 2_000_000_000_000

describe('perf-notice-ledger once-only notices', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('shows orca-chat-history at most once across windows and weeks', () => {
    expect(canShowPerfNotice('orca-chat-history', AFTER_QUIET)).toBe(true)

    recordPerfNoticeShown('orca-chat-history', AFTER_QUIET)
    expect(canShowPerfNotice('orca-chat-history', AFTER_QUIET + 30 * DAY)).toBe(false)
    // Repeating notices still recover after a week.
    expect(canShowPerfNotice('hidden-browser-tabs', AFTER_QUIET + 8 * DAY)).toBe(true)
  })

  it('alternates urgent notices by least recently shown so disk cannot starve memory', () => {
    const candidates = ['disk-almost-full', 'memory-pressure'] as const
    // Both never shown: the first candidate wins the tie.
    expect(pickLeastRecentlyShownPerfNotice(candidates)).toBe('disk-almost-full')

    recordPerfNoticeShown('disk-almost-full', AFTER_QUIET)
    // The never-shown memory notice is older, so it wins next.
    expect(pickLeastRecentlyShownPerfNotice(candidates)).toBe('memory-pressure')

    recordPerfNoticeShown('memory-pressure', AFTER_QUIET + DAY)
    // Now disk is the older one again.
    expect(pickLeastRecentlyShownPerfNotice(candidates)).toBe('disk-almost-full')
    // Both are eligible a day after the later show.
    expect(canShowPerfNotice('disk-almost-full', AFTER_QUIET + 2 * DAY)).toBe(true)
    expect(canShowPerfNotice('memory-pressure', AFTER_QUIET + 2 * DAY)).toBe(true)
    // No candidates picks nothing.
    expect(pickLeastRecentlyShownPerfNotice([])).toBeNull()
  })
})
