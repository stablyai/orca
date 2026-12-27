import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderSegment } from './StatusBarProviderSegment'
import { USAGE_ROSTER_GRID_CLASS, UsageRow } from './UsageRosterRowSummary'
import { ProviderPanel } from './provider-usage-panel'
import { getUsageRosterRowState } from './usage-roster-row-state'

const NOW = Date.now()
const HOUR = 3_600_000

const NOT_REPORTED: ProviderRateLimits = {
  provider: 'muse',
  session: null,
  weekly: null,
  updatedAt: NOW,
  error: 'Muse has not reported usage in this window yet. Usage appears after you next use Muse.',
  status: 'error',
  usageMetadata: { source: 'cli', failureKind: 'usage-not-reported' }
}

const KEPT_WEEKLY: ProviderRateLimits = {
  ...NOT_REPORTED,
  updatedAt: NOW - 7 * HOUR,
  weekly: {
    usedPercent: 49,
    windowMinutes: 10_080,
    resetsAt: NOW + 76 * HOUR,
    resetDescription: null
  }
}

function surfaces(p: ProviderRateLimits) {
  return defineFixture({
    width: 420,
    render: () => (
      <div className="flex flex-col gap-4 bg-background p-3 text-xs">
        <div className="flex gap-6">
          <ProviderSegment p={p} display="used" mode="verbose" />
          <ProviderSegment p={p} display="used" mode="compact" />
        </div>
        <div className={USAGE_ROSTER_GRID_CLASS}>
          <div>
            <UsageRow
              p={p}
              display="used"
              now={NOW}
              showSignInAction={false}
              state={getUsageRosterRowState(p, p.weekly !== null, undefined, 'verbose')}
            />
          </div>
        </div>
        <div className="rounded-md border border-border bg-popover p-3">
          <ProviderPanel p={p} />
        </div>
      </div>
    )
  })
}

export const notReported = surfaces(NOT_REPORTED)
export const keptWeekly = surfaces(KEPT_WEEKLY)
