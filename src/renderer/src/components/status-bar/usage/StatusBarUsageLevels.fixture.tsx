import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageUnitLabel } from './usage-unit-label'
import { UsageOverflowChip } from './usage-overflow-chip'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

const NOW = Date.now()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

function provider(
  id: ProviderRateLimits['provider'],
  windows: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider: id,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...windows
  }
}

// Seeded fake readings at a calm, a nearly spent and a spent level, plus a Fable-only reading.
function providersAt(level: number): ProviderRateLimits[] {
  return [
    provider('claude', {
      session: win(level, 300, 3 * HOUR),
      weekly: win(Math.max(0, level - 20), 10_080, 4 * DAY),
      fableWeekly: win(level, 10_080, 4 * DAY)
    }),
    provider('codex', { session: win(18, 300, 2 * HOUR), weekly: win(level, 10_080, 6 * DAY) }),
    provider('opencode-go', { session: win(level, 300, HOUR), weekly: win(12, 10_080, 5 * DAY) }),
    provider('grok', { weekly: win(level, 10_080, 6 * DAY) })
  ]
}

const FABLE_ONLY = provider('claude', { fableWeekly: win(100, 10_080, 4 * DAY) })

const ROWS: { label: string; providers: ProviderRateLimits[] }[] = [
  { label: '39%', providers: providersAt(39) },
  { label: '86%', providers: providersAt(86) },
  { label: '98%', providers: providersAt(98) },
  { label: 'Fable only', providers: [FABLE_ONLY] }
]

function levelsFixture(mode: StatusBarUsageMode) {
  return defineFixture({
    width: 960,
    render: () => (
      <div className="flex flex-col gap-2 bg-background p-3 text-xs">
        {ROWS.flatMap((row) =>
          [false, true].map((compact) => (
            <div
              key={`${row.label}-${compact}`}
              className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1"
            >
              <span className="w-32 shrink-0 text-muted-foreground">{`${row.label} · ${compact ? 'narrow' : 'normal'}`}</span>
              {mode === 'compact' ? <UsageUnitLabel display="used" /> : null}
              {row.providers.map((p) => (
                <ProviderSegment
                  key={p.provider}
                  p={p}
                  compact={compact}
                  display="used"
                  mode={mode}
                />
              ))}
            </div>
          ))
        )}
      </div>
    )
  })
}

export const detailed = levelsFixture('verbose')
export const compact = levelsFixture('compact')

// Why: the unit label must sit at the same 11px as the bar's other text in every locale.
function barFixture(uiLanguage: 'en' | 'zh', width: number) {
  const rows = [providersAt(73).slice(0, 1), providersAt(73)]
  return defineFixture({
    width,
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage } },
    render: () => (
      <div className="flex flex-col gap-2 bg-background p-2">
        {rows.map((providers) => (
          <div
            key={providers.length}
            data-orca-status-bar=""
            className="flex h-6 items-center gap-3.5 overflow-clip whitespace-nowrap bg-background px-3.5 text-xs"
          >
            <UsageUnitLabel display="used" />
            {providers.map((p) => (
              <ProviderSegment key={p.provider} p={p} compact display="used" mode="compact" />
            ))}
            {providers.length > 1 ? (
              <UsageOverflowChip hidden={providers.slice(2)} providerCount={4} display="used" />
            ) : null}
          </div>
        ))}
      </div>
    )
  })
}

export const barEnglish = barFixture('en', 360)
export const barChinese = barFixture('zh', 360)
export const barChineseNarrow = barFixture('zh', 200)

export const compactWindows = defineFixture({
  width: 300,
  render: () => (
    <div className="flex flex-col gap-2 bg-background p-2">
      {[win(4, 300, 0), win(100, 300, 75 * 60_000), win(100, 300, 42.5 * 60_000)].map((hourly) => {
        const gemini = provider('antigravity', {
          buckets: [
            { ...win(100, 10_080, DAY), name: 'Claude/GPT Weekly', group: 'Claude and GPT models' },
            { ...win(19, 10_080, DAY), name: 'Gemini Weekly', group: 'Gemini models' },
            { ...hourly, name: 'Gemini 5h', group: 'Gemini models' }
          ]
        })
        return (
          <div
            key={hourly.resetsAt}
            data-orca-status-bar=""
            className="flex h-6 items-center justify-end gap-3.5 text-xs"
          >
            <UsageUnitLabel display="used" />
            <ProviderSegment
              p={provider('claude', { session: win(99, 300, HOUR), weekly: win(19, 10_080, DAY) })}
              mode="compact"
              display="used"
            />
            <ProviderSegment p={gemini} mode="compact" display="used" />
          </div>
        )
      })}
      {[
        win(68, 43_200, 8 * DAY),
        win(100, 43_200, 2.5 * DAY),
        win(100, 43_200, 2.5 * HOUR),
        win(100, 43_200, 30.5 * 60_000)
      ].map((monthly) => (
        <div
          key={monthly.resetsAt}
          data-orca-status-bar=""
          className="flex h-6 items-center justify-end gap-3.5 text-xs"
        >
          <UsageUnitLabel display="used" />
          <ProviderSegment
            p={provider('claude', { weekly: { ...monthly, windowMinutes: 10_080 } })}
            mode="compact"
            display="used"
          />
          <ProviderSegment p={provider('grok', { monthly })} mode="compact" display="used" />
        </div>
      ))}
    </div>
  )
})
