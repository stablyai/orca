import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { buildUsageReport } from './usage-report'

const NOW = 1_800_000_000_000
const MIN = 60_000
const DAY = 24 * 60 * MIN

describe('buildUsageReport', () => {
  it('reports each window with its pace and skips providers that are not set up', () => {
    const rateLimits = createEmptyRateLimitState({
      kimi: {
        provider: 'kimi',
        session: null,
        weekly: null,
        updatedAt: NOW,
        error: 'Not signed in to Kimi Code',
        status: 'unavailable'
      },
      claude: {
        provider: 'claude',
        session: null,
        weekly: {
          usedPercent: 10,
          windowMinutes: 10080,
          resetsAt: NOW + 5 * DAY,
          resetDescription: null
        },
        updatedAt: NOW,
        error: null,
        status: 'ok'
      },
      cursor: {
        provider: 'cursor',
        session: null,
        weekly: null,
        buckets: [
          {
            name: 'Pro',
            usedPercent: 10,
            windowMinutes: 60,
            resetsAt: NOW + 45 * MIN,
            resetDescription: null
          }
        ],
        updatedAt: NOW,
        error: null,
        status: 'ok'
      }
    })

    const report = buildUsageReport(rateLimits, NOW)

    expect(
      report.providers.map((p) => [
        p.provider,
        p.windows.map((w) => [w.kind, w.name, w.pace?.stage, w.pace?.displayDeltaPercent])
      ])
    ).toEqual([
      ['claude', [['weekly', undefined, 'reserve', 19]]],
      ['cursor', [['bucket', 'Pro', 'reserve', 15]]]
    ])
  })
})
