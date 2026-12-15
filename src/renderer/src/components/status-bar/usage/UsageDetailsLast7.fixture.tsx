import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Dialog } from '@/components/ui/dialog'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  normalizeUsageReadingAccountKey,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { UsageDetailsDialogFrame } from './UsageDetailsDialog'
import { UsageDetailsSubContentView } from './UsageDetailsSubContent'
import { buildAccountRowFromLimits, buildUsageDetailsSection } from './usage-details-model'

const NOW = new Date(2026, 11, 14, 12).getTime()
// Why: the dialog header reads the real clock, so its "Updated" time stays relative to it.
const UPDATED_AT = Date.now() - 2 * 60_000
const MIN = 60_000
const HOUR = 60 * MIN
const noop = (): void => {}

type Section = ReturnType<typeof buildUsageDetailsSection>

function win(usedPercent: number, windowMinutes: number, resetInMin: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetInMin * MIN, resetDescription: null }
}

function limits(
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

function section(rows: [id: string, sub: string | null, ProviderRateLimits][]): Section {
  return buildUsageDetailsSection(
    rows[0][2],
    rows.map(([id, sub, rowLimits], idx) =>
      buildAccountRowFromLimits({
        id,
        label: id[0].toUpperCase() + id.slice(1),
        sub,
        active: idx === 0,
        limits: rowLimits,
        isFetching: false,
        now: NOW
      })
    ),
    'used',
    NOW
  )
}

// Hourly readings over the last 8 days: weekly windows ramp up to each past reset, 5h windows are
// used in every third window (every window, read each half hour, when heavy), and `freshIds`
// accounts only started reporting 18 hours ago.
function buildReadings(
  sections: readonly Section[],
  freshIds: ReadonlySet<string>,
  heavy: boolean
) {
  const series: UsageReadingsSnapshot['series'] = {}
  for (const sec of sections) {
    sec.accounts.forEach((account, accountIdx) => {
      const readingsId = account.readingsAccountId ?? account.id
      const accountKey = normalizeUsageReadingAccountKey(
        readingsId === 'system' ? null : readingsId
      )
      const fresh = freshIds.has(account.id)
      for (const w of account.windows) {
        if (w.resetsAt === null) {
          continue
        }
        const windowMs = w.windowMinutes * MIN
        const currentStart = w.resetsAt - windowMs
        const points: [number, number, number][] = []
        const step = fresh ? 6 * HOUR : heavy ? HOUR / 2 : HOUR
        for (let t = NOW - (fresh ? 18 : 192) * HOUR; t < NOW; t += step) {
          const back = Math.max(0, Math.ceil((currentStart - t) / windowMs))
          const start = currentStart - back * windowMs
          const share = (t - start) / windowMs
          const used =
            back === 0
              ? (w.usedPercent * (t - start)) / Math.max(1, NOW - start)
              : windowMs >= 24 * HOUR
                ? Math.min(100, 55 + accountIdx * 12 + back * 9) * share
                : heavy || back % 3 === 0
                  ? (30 + ((back * 17 + accountIdx * 11) % 55)) * share
                  : 0
          points.push([
            Math.floor(t / 1000),
            Math.round(used),
            Math.floor((start + windowMs) / 1000)
          ])
        }
        series[buildUsageReadingSeriesKey('local', sec.provider, accountKey, w.readingWindowKey)] =
          { windowMinutes: w.windowMinutes, points }
      }
    })
  }
  return { version: 1 as const, series }
}

function Last7Dialog({
  sections,
  freshIds,
  heavy = false
}: {
  sections: Section[]
  freshIds?: Set<string>
  heavy?: boolean
}) {
  const [view, setView] = useState<'ring' | 'trend' | 'pace'>('trend')
  return (
    <TooltipProvider>
      <Dialog defaultOpen>
        <UsageDetailsDialogFrame
          view={view}
          onViewChange={setView}
          hasCharts
          lastUpdatedAt={UPDATED_AT}
        >
          <UsageDetailsSubContentView
            sections={sections}
            display="used"
            view={view}
            readings={buildReadings(sections, freshIds ?? new Set(), heavy)}
            now={NOW}
            canSignIn={() => true}
            onSignIn={noop}
            onManageAccounts={noop}
          />
        </UsageDetailsDialogFrame>
      </Dialog>
    </TooltipProvider>
  )
}

// Staggered weekly resets: 1, 3 and 5 days ago, so each line drops at a different point.
const codex = (): Section =>
  section([
    ['ben', 'Pro', limits('codex', { weekly: win(64, 10_080, 6 * 1440) })],
    ['ada', 'Pro', limits('codex', { weekly: win(41, 10_080, 4 * 1440) })],
    ['cy', 'Pro', limits('codex', { weekly: win(22, 10_080, 2 * 1440) })]
  ])

const claude = (): Section =>
  section([
    [
      'mia',
      'Max',
      limits('claude', { session: win(36, 300, 155), weekly: win(48, 10_080, 3 * 1440 + 200) })
    ],
    [
      'lee',
      'Pro',
      limits('claude', { session: win(12, 300, 280), weekly: win(9, 10_080, 6 * 1440 + 900) })
    ]
  ])

const antigravity = (): Section => {
  const agy = (weekly: number, resetDays: number): ProviderRateLimits =>
    limits('antigravity', {
      buckets: [
        { name: 'Gemini · Weekly', ...win(weekly, 10_080, resetDays * 1440) },
        { name: 'Gemini · 5h', ...win(40, 300, 180) }
      ]
    })
  return section([
    ['rio', null, agy(38, 3.5)],
    ['delta', null, agy(70, 1.2)]
  ])
}

export const last7Codex = defineFixture({
  width: 1024,
  render: () => <Last7Dialog sections={[codex()]} />
})

export const last7ClaudeFreshAccount = defineFixture({
  width: 1024,
  render: () => <Last7Dialog sections={[claude()]} freshIds={new Set(['lee'])} />
})

export const last7Antigravity = defineFixture({
  width: 1024,
  render: () => <Last7Dialog sections={[antigravity()]} />
})

export const last7ResetHover = defineFixture({
  width: 1024,
  render: () => <Last7Dialog sections={[codex()]} />,
  interact: async () => {
    const marker = document.querySelector('[data-usage-trend-reset="ada"] circle')
    marker?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

export const last7ClaudeHeavy5h = defineFixture({
  width: 1024,
  render: () => (
    <Last7Dialog
      sections={[
        section([
          ['mia', 'Max', limits('claude', { session: win(36, 300, 155) })],
          ['lee', 'Pro', limits('claude', { session: win(58, 300, 95) })]
        ])
      ]}
      heavy
    />
  )
})

export const pausedAccount = defineFixture({
  width: 1024,
  render: () => {
    const base = codex()
    return (
      <Last7Dialog
        sections={[
          {
            ...base,
            accounts: base.accounts.map((a) => (a.id === 'ada' ? { ...a, paused: true } : a))
          }
        ]}
      />
    )
  }
})
