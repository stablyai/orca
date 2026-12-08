import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { CodexResetActionButton } from '../accounts/CodexResetCredits'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import {
  buildAccountRowFromLimits,
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  sortUsageDetailsSections
} from './usage-details-model'

const NOW = Date.now()
const MIN = 60_000
const noop = (): void => {}

function makeLimits(
  provider: ProviderRateLimits['provider'],
  partial: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    session: null,
    weekly: null,
    updatedAt: NOW - 2 * MIN,
    error: null,
    ...partial
  }
}

function buildSeededSections(
  display: 'remaining' | 'used',
  mode: 'normal' | 'atlimit' | 'stale-missing'
) {
  const codexProvider = makeLimits('codex', {
    planType: 'pro',
    weekly: {
      usedPercent: mode === 'atlimit' ? 100 : 79,
      windowMinutes: 10_080,
      resetsAt: NOW + 3480 * MIN,
      resetDescription: null
    }
  })
  const codexAccounts = [
    buildAccountRowFromLimits({
      id: 'ben',
      label: 'ben@example.test',
      sub: 'Pro',
      active: true,
      limits: codexProvider,
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'ada',
      label: 'ada@example.test',
      sub: 'Pro Max',
      active: false,
      limits: makeLimits('codex', {
        weekly: {
          usedPercent: 42,
          windowMinutes: 10_080,
          resetsAt: NOW + 3640 * MIN,
          resetDescription: null
        }
      }),
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'cy',
      label: 'cy@example.test',
      sub: 'Pro',
      active: false,
      limits:
        mode === 'stale-missing'
          ? null
          : makeLimits('codex', {
              weekly: {
                usedPercent: 70,
                windowMinutes: 10_080,
                resetsAt: NOW + 3479 * MIN,
                resetDescription: null
              }
            }),
      isFetching: false,
      signedOut: mode === 'stale-missing',
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'dee',
      label: 'dee@example.test',
      sub: 'Pro',
      active: false,
      limits: makeLimits('codex', {
        status: mode === 'stale-missing' ? 'error' : 'ok',
        error: mode === 'stale-missing' ? 'Could not read usage · retry in 2m' : null,
        updatedAt: mode === 'stale-missing' ? NOW - 190 * MIN : NOW - 2 * MIN,
        weekly:
          mode === 'stale-missing'
            ? null
            : {
                usedPercent: 88,
                windowMinutes: 10_080,
                resetsAt: NOW + 3481 * MIN,
                resetDescription: null
              }
      }),
      isFetching: false,
      now: NOW
    })
  ]

  const claudeProvider = makeLimits('claude', {
    planType: 'max',
    session: {
      usedPercent: mode === 'atlimit' ? 100 : 36,
      windowMinutes: 300,
      resetsAt: NOW + 155 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 29,
      windowMinutes: 10_080,
      resetsAt: NOW + 8370 * MIN,
      resetDescription: null
    }
  })
  const claudeAccounts = [
    buildAccountRowFromLimits({
      id: 'mia',
      label: 'mia@example.test',
      sub: 'Max',
      active: true,
      limits: claudeProvider,
      isFetching: false,
      now: NOW
    }),
    buildAccountRowFromLimits({
      id: 'lee',
      label: 'lee@example.test',
      sub: 'Pro',
      active: false,
      limits:
        mode === 'stale-missing'
          ? null
          : makeLimits('claude', {
              session: {
                usedPercent: 64,
                windowMinutes: 300,
                resetsAt: NOW + 140 * MIN,
                resetDescription: null
              },
              weekly: {
                usedPercent: 58,
                windowMinutes: 10_080,
                resetsAt: NOW + 8120 * MIN,
                resetDescription: null
              }
            }),
      isFetching: false,
      notChecked: mode === 'stale-missing',
      now: NOW
    })
  ]

  const opencodeProvider = makeLimits('opencode-go', {
    session: {
      usedPercent: 3,
      windowMinutes: 300,
      resetsAt: NOW + 285 * MIN,
      resetDescription: null
    },
    weekly: {
      usedPercent: 34,
      windowMinutes: 10_080,
      resetsAt: NOW + 7830 * MIN,
      resetDescription: null
    },
    monthly: {
      usedPercent: 19,
      windowMinutes: 43_200,
      resetsAt: NOW + 32_310 * MIN,
      resetDescription: null
    }
  })

  const deepseekProvider = makeLimits('deepseek', {
    prepaidBalance: {
      available: true,
      entries: [{ currencyCode: 'USD', total: 42.1, granted: 0, toppedUp: 42.1 }]
    }
  })

  return sortUsageDetailsSections([
    buildUsageDetailsSection(codexProvider, codexAccounts, display, NOW),
    buildUsageDetailsSection(claudeProvider, claudeAccounts, display, NOW),
    buildUsageDetailsSection(
      opencodeProvider,
      [buildSingleProviderAccountRow(opencodeProvider, NOW)],
      display,
      NOW
    ),
    buildUsageDetailsSection(deepseekProvider, [], display, NOW)
  ])
}

export const usageDetailsNormal = defineFixture({
  width: 520,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[460px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('remaining', 'normal')}
          display="remaining"
          view="ring"
          onAgentViewChange={noop}
          now={NOW}
          oldestUpdatedAt={NOW - 2 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </div>
    </TooltipProvider>
  )
})

export const usageDetailsAtLimitReset = defineFixture({
  width: 680,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[620px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('remaining', 'atlimit')}
          display="remaining"
          now={NOW}
          oldestUpdatedAt={NOW - 2 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
          resetActionByProvider={{
            codex: (
              <CodexResetActionButton
                resetCreditCount={2}
                isRedeemingReset={false}
                onReset={noop}
              />
            ),
            claude: (
              <CodexResetActionButton
                resetCreditCount={1}
                isRedeemingReset={false}
                onReset={noop}
              />
            )
          }}
        />
      </div>
    </TooltipProvider>
  )
})

export const usageDetailsUsedMode = defineFixture({
  width: 680,
  render: () => (
    <TooltipProvider>
      <div className="flex max-h-[640px] w-[620px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
        <UsageDetailsSubContentView
          sections={buildSeededSections('used', 'stale-missing')}
          display="used"
          now={NOW}
          oldestUpdatedAt={NOW - 190 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </div>
    </TooltipProvider>
  )
})

function buildSeededReadings(): UsageReadingsSnapshot {
  const hour = 60 * MIN
  const mk = (
    p: string,
    a: string,
    w: string,
    m: number,
    r: number,
    pts: readonly [number, number][]
  ) => ({
    key: buildUsageReadingSeriesKey('local', p, a, w),
    val: {
      windowMinutes: m,
      points: pts.map(
        ([h, u]) => [Math.floor((NOW - h * hour) / 1000), u, Math.floor(r / 1000)] as const
      )
    }
  })
  const entries = [
    mk('codex', 'ben', 'weekly', 10_080, NOW + 3480 * MIN, [
      [108, 4],
      [88, 18],
      [68, 34],
      [48, 52],
      [24, 67],
      [4, 77]
    ]),
    mk('codex', 'ada', 'weekly', 10_080, NOW + 3640 * MIN, [
      [108, 2],
      [88, 10],
      [68, 18],
      [48, 26],
      [24, 35],
      [4, 41]
    ]),
    mk('codex', 'cy', 'weekly', 10_080, NOW + 3479 * MIN, [
      [108, 6],
      [88, 20],
      [68, 35],
      [48, 49],
      [24, 61],
      [4, 69]
    ]),
    mk('codex', 'dee', 'weekly', 10_080, NOW + 3481 * MIN, [
      [108, 8],
      [88, 28],
      [68, 46],
      [48, 64],
      [24, 79],
      [4, 87]
    ]),
    mk('claude', 'mia', 'session', 300, NOW + 155 * MIN, [
      [2.4, 4],
      [1.8, 14],
      [1.2, 23],
      [0.5, 33]
    ]),
    mk('claude', 'lee', 'session', 300, NOW + 140 * MIN, [
      [2.4, 12],
      [1.8, 28],
      [1.2, 46],
      [0.5, 60]
    ]),
    mk('claude', 'mia', 'weekly', 10_080, NOW + 96 * hour, [
      [64, 4],
      [48, 11],
      [24, 20],
      [4, 27]
    ]),
    mk('claude', 'lee', 'weekly', 10_080, NOW + 92 * hour, [
      [64, 14],
      [48, 29],
      [24, 45],
      [4, 56]
    ])
  ]
  const series: UsageReadingsSnapshot['series'] = {}
  for (const e of entries) {
    series[e.key] = e.val
  }
  return { version: 1, series }
}

function chartFixture(view: 'trend' | 'pace', readings: UsageReadingsSnapshot, width = 460) {
  return (
    <TooltipProvider>
      <div
        className="flex max-h-[640px] flex-col overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl"
        style={{ width }}
      >
        <UsageDetailsSubContentView
          sections={buildSeededSections('remaining', 'normal')}
          display="remaining"
          view={view}
          onAgentViewChange={noop}
          readings={readings}
          now={NOW}
          oldestUpdatedAt={NOW - 2 * MIN}
          canSignIn={() => true}
          onSignIn={noop}
          onManageAccounts={noop}
        />
      </div>
    </TooltipProvider>
  )
}

export const usageDetailsTrend = defineFixture({
  width: 520,
  render: () => chartFixture('trend', buildSeededReadings())
})

export const usageDetailsPace = defineFixture({
  width: 520,
  render: () => chartFixture('pace', buildSeededReadings())
})

export const usageDetailsDayOne = defineFixture({
  width: 520,
  render: () => chartFixture('trend', { version: 1, series: {} })
})

export const usageDetailsNarrow = defineFixture({
  width: 440,
  render: () => chartFixture('trend', buildSeededReadings(), 400)
})
