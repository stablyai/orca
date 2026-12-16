import { describe, expect, it } from 'vitest'
import { formatRailMetric, resolveScrollSpyProvider } from './UsageDetailsRail'

describe('UsageDetailsRail helpers', () => {
  it('formats tightest remaining %, used %, urgent threshold, prepaid balance, and missing readings', () => {
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10 }, 'remaining')).toEqual({
      text: '10%',
      urgent: true
    })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10 }, 'used')).toEqual({
      text: '90%',
      urgent: true
    })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10.33 }, 'remaining')).toEqual(
      {
        text: '10%',
        urgent: true
      }
    )
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 33.4 }, 'remaining')).toEqual({
      text: '33%',
      urgent: false
    })
    expect(
      formatRailMetric({ balanceLabel: '$42.10', tightestRemaining: 1001 }, 'remaining')
    ).toEqual({ text: '$', urgent: false })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 1000 }, 'remaining')).toEqual({
      text: '—',
      urgent: false
    })
  })

  it('tracks scroll position and keeps a clicked bottom agent selected at the end of the list', () => {
    const entries = [
      { provider: 'antigravity' as const, relativeTop: -320 },
      { provider: 'codex' as const, relativeTop: 12 },
      { provider: 'claude' as const, relativeTop: 340 }
    ]

    expect(
      resolveScrollSpyProvider(entries, {
        scrollTop: 320,
        clientHeight: 500,
        scrollHeight: 1000,
        lockedProvider: null,
        lockActive: false
      })
    ).toEqual({ provider: 'codex', keepLock: false })

    // When scrolled to the bottom after clicking the last agent, keep the clicked agent active
    // even though the previous section's top is still above the threshold.
    expect(
      resolveScrollSpyProvider(entries, {
        scrollTop: 500,
        clientHeight: 500,
        scrollHeight: 1000,
        lockedProvider: 'claude',
        lockActive: false
      })
    ).toEqual({ provider: 'claude', keepLock: true })

    // Once the user scrolls up off the bottom (lock expired), selection follows the scroll again.
    expect(
      resolveScrollSpyProvider(entries, {
        scrollTop: 320,
        clientHeight: 500,
        scrollHeight: 1000,
        lockedProvider: 'claude',
        lockActive: false
      })
    ).toEqual({ provider: 'codex', keepLock: false })
  })
})
