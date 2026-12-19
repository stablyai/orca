// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { canShowPerfNotice, recordPerfNoticeShown } from './perf-notice-ledger'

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
})
