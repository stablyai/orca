// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { canShowPerfNotice, recordPerfNoticeShown } from './perf-notice-ledger'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

describe('perf-notice-ledger once-only notices', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('shows orca-chat-history at most once across windows and weeks', () => {
    const afterQuiet = Date.now() + 15 * MINUTE
    expect(canShowPerfNotice('orca-chat-history', afterQuiet)).toBe(true)

    recordPerfNoticeShown('orca-chat-history', afterQuiet)
    expect(canShowPerfNotice('orca-chat-history', afterQuiet + 30 * DAY)).toBe(false)
    // Repeating notices still recover after a week.
    expect(canShowPerfNotice('hidden-browser-tabs', afterQuiet + 8 * DAY)).toBe(true)
  })
})
