import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'

const now = Date.now()
const hour = 3_600_000

function pool(
  group: string,
  windowMinutes: number,
  usedPercent: number,
  hoursLeft: number | null
): RateLimitBucket {
  return {
    name: group,
    group,
    windowMinutes,
    usedPercent,
    resetsAt: hoursLeft === null ? null : now + hoursLeft * hour + 5_000,
    resetDescription: null
  }
}

function menu(
  display: UsagePercentageDisplay,
  buckets: RateLimitBucket[],
  variant: 'account' | 'default'
) {
  const provider: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets,
    status: 'ok',
    updatedAt: now,
    error: null
  }
  return defineFixture({
    width: 460,
    store: { usagePercentageDisplay: display },
    render: () => (
      <div className="flex h-[340px] items-end p-2">
        <ProviderDetailsMenu
          provider={provider}
          variant={variant}
          accountLabel="demo@example.com"
          ariaLabel="Antigravity"
          iconOnly
          open
        />
      </div>
    )
  })
}

const windows = [
  pool('Gemini', 300, 30, 4),
  pool('Gemini', 10_080, 10, 134.4),
  pool('Claude/GPT', 300, 80, 1.5),
  pool('Claude/GPT', 10_080, 90, 8.4)
]

export const used = menu('used', windows, 'account')
export const remaining = menu('remaining', windows, 'account')
export const resetBoundaries = menu(
  'used',
  [
    pool('Gemini', 300, 20, 4),
    pool('Gemini', 10_080, 30, null),
    pool('Claude/GPT', 300, 40, -1),
    pool('Claude/GPT', 10_080, 50, 169)
  ],
  'default'
)
