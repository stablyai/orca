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

function pool(group: string, usedPercent: number, windowMinutes: number, resetsInMs: number) {
  return {
    ...win(usedPercent, windowMinutes, resetsInMs),
    name: `${group} ${windowMinutes}`,
    group
  }
}

// A fresh 5h window has not started, so it has no reset yet.
const FRESH_SESSION: RateLimitWindow = { ...win(0, 300, 0), resetsAt: null }

// A spent window blocks the windows it stacks with, so readings that lapse before it frees are moot.
const WEEKLY_SPENT: ProviderRateLimits[] = [
  provider('claude', {
    session: FRESH_SESSION,
    weekly: win(100, 10_080, 2 * DAY + 4 * HOUR),
    fableWeekly: win(30, 10_080, 2 * DAY + 4 * HOUR)
  }),
  provider('codex', { session: win(15, 300, 3 * HOUR), weekly: win(100, 10_080, 3 * DAY) }),
  provider('opencode-go', {
    session: win(10, 300, 2 * HOUR),
    weekly: win(40, 10_080, 5 * DAY),
    monthly: win(100, 43_200, 12 * DAY)
  })
]

// A spent 5h window frees first, so the longer readings still say what is left afterwards.
const SESSION_SPENT: ProviderRateLimits[] = [
  provider('claude', {
    session: win(100, 300, 3 * HOUR),
    weekly: win(78, 10_080, 4 * DAY),
    fableWeekly: win(98, 10_080, 4 * DAY)
  }),
  provider('antigravity', {
    buckets: [
      pool('Gemini models', 100, 300, 3 * HOUR),
      pool('Gemini models', 65, 10_080, 4 * DAY),
      pool('Claude and GPT models', 0, 300, 5 * HOUR),
      pool('Claude and GPT models', 100, 10_080, 2 * DAY)
    ]
  })
]

const ROWS: { label: string; providers: ProviderRateLimits[] }[] = [
  { label: '39%', providers: providersAt(39) },
  { label: '86%', providers: providersAt(86) },
  { label: '98%', providers: providersAt(98) },
  { label: 'Fable only', providers: [FABLE_ONLY] },
  { label: 'Weekly spent', providers: WEEKLY_SPENT },
  { label: '5h spent', providers: SESSION_SPENT }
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

// A typical multi-provider bar: Codex, Antigravity's two model pools, and Claude with Fable.
const EVERYDAY: ProviderRateLimits[] = [
  provider('codex', {
    session: win(42, 300, 4 * HOUR + 3 * 60_000),
    weekly: win(7, 10_080, 6 * DAY)
  }),
  provider('antigravity', {
    buckets: [
      pool('Gemini models', 0, 300, 5 * HOUR),
      pool('Gemini models', 91, 10_080, 3 * DAY + 11 * HOUR),
      pool('Claude and GPT models', 0, 300, 5 * HOUR),
      pool('Claude and GPT models', 1, 10_080, 3 * DAY + 12 * HOUR)
    ]
  }),
  provider('claude', {
    session: { ...win(0, 300, 0), resetsAt: null },
    weekly: win(45, 10_080, 2 * DAY + 15 * HOUR),
    fableWeekly: win(3, 10_080, 2 * DAY + 15 * HOUR)
  })
]

// The same bar mid-session: Gemini's 5h window is partly used too.
const EVERYDAY_MID_SESSION: ProviderRateLimits[] = EVERYDAY.map((p) =>
  p.provider === 'antigravity'
    ? {
        ...p,
        buckets: p.buckets?.map((bucket) =>
          bucket.group === 'Gemini models' && bucket.windowMinutes === 300
            ? { ...bucket, usedPercent: 60, resetsAt: NOW + 2 * HOUR + 14 * 60_000 }
            : bucket
        )
      }
    : p
)

// Hot sessions: the 5h windows warn too (Codex yellow, Gemini red).
const EVERYDAY_HOT_SESSION: ProviderRateLimits[] = EVERYDAY_MID_SESSION.map((p) =>
  p.provider === 'codex'
    ? { ...p, session: win(85, 300, HOUR + 20 * 60_000) }
    : p.provider === 'antigravity'
      ? {
          ...p,
          buckets: p.buckets?.map((bucket) =>
            bucket.group === 'Gemini models' && bucket.windowMinutes === 300
              ? { ...bucket, usedPercent: 94 }
              : bucket
          )
        }
      : p
)

const EVERYDAY_ROWS = [
  { key: 'everyday', providers: EVERYDAY },
  { key: 'mid-session', providers: EVERYDAY_MID_SESSION },
  { key: 'hot-session', providers: EVERYDAY_HOT_SESSION },
  { key: 'nearly-spent', providers: providersAt(86) },
  { key: 'weekly-spent', providers: WEEKLY_SPENT }
]

function everydayBar(mode: StatusBarUsageMode) {
  return defineFixture({
    width: 980,
    render: () => (
      <div className="flex flex-col gap-2 bg-background p-2">
        {EVERYDAY_ROWS.map(({ key, providers }) => (
          <div
            key={key}
            data-orca-status-bar=""
            className="flex h-6 items-center gap-4 overflow-clip whitespace-nowrap bg-shell-frame px-3.5 text-xs"
          >
            <UsageUnitLabel display="used" />
            {providers.map((p) => (
              <ProviderSegment key={p.provider} p={p} display="used" mode={mode} />
            ))}
          </div>
        ))}
      </div>
    )
  })
}

export const everydayDetailed = everydayBar('verbose')
export const everydayCompact = everydayBar('compact')
