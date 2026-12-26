import * as z from 'zod'
import type { AccountsSnapshot, ProviderRateLimits } from '../../accounts/accounts-snapshot'
import { resolveUsageWindowRows } from '../../accounts/usage/usage-window-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import { selectHomeUsageSections } from '../tabs/home-usage-cards'

const UsageWidgetWindowSchema = z.object({
  /** Stable within a provider: "session:0", "fableWeekly:0", "bucket:<pool>:0". */
  key: z.string(),
  kind: z.enum(['session', 'weekly', 'fableWeekly', 'monthly', 'plan', 'mcp', 'bucket']),
  /** The Usage tab's label in the UI language: "5h", "7d", "Fable", "Gemini Pro · 7d". */
  label: z.string(),
  usedPercent: z.number(),
  windowMinutes: z.number(),
  resetsAt: z.number().nullable()
})

// Reserved for desktop token totals (#39265); nothing fills it yet.
const UsageWidgetTokenStatsSchema = z.object({
  range: z.enum(['7d', '30d']),
  totalTokens: z.number(),
  costUsd: z.number().nullable().optional(),
  updatedAt: z.number()
})

const UsageWidgetSummarySchema = z.object({
  version: z.literal(2),
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** Streaming live usage now; false keeps the numbers it last sent. */
      online: z.boolean(),
      /** Its newest provider update. */
      snapshotAt: z.number(),
      providers: z.array(
        z.object({
          provider: z.string().min(1),
          updatedAt: z.number(),
          windows: z.array(UsageWidgetWindowSchema),
          tokenStats: UsageWidgetTokenStatsSchema.optional()
        })
      )
    })
  )
})

// What the first widget build (#47097) stored: the 5-hour and weekly windows only.
const LegacyWindowSchema = z.object({ usedPercent: z.number(), resetsAt: z.number().nullable() })
const LegacySummarySchema = z.object({
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      providers: z.array(
        z.object({
          provider: z.string().min(1),
          updatedAt: z.number(),
          session: LegacyWindowSchema.nullable(),
          weekly: LegacyWindowSchema.nullable()
        })
      )
    })
  )
})

/** What home screen widgets may know about each desktop: no emails, org names or other logins leave the app. */
export type UsageWidgetSummary = z.infer<typeof UsageWidgetSummarySchema>
export type UsageWidgetHost = UsageWidgetSummary['hosts'][number]
export type UsageWidgetProvider = UsageWidgetHost['providers'][number]
export type UsageWidgetWindow = UsageWidgetProvider['windows'][number]

// Every window the Usage tab draws, so Fable, monthly, plan and pool limits reach the widget too.
// As read, without usageAfterReset(): the widget shows 0% itself when a reset passes, app closed or not.
function widgetProvider(limits: ProviderRateLimits | null, t: Translate): UsageWidgetProvider[] {
  if (!limits || limits.updatedAt <= 0) {
    return []
  }
  const windows = resolveUsageWindowRows(limits, t).flatMap((row): UsageWidgetWindow[] =>
    row.window
      ? [
          {
            key: row.key,
            kind: row.kind,
            label: row.label,
            usedPercent: row.window.usedPercent,
            windowMinutes: row.window.windowMinutes,
            resetsAt: row.window.resetsAt
          }
        ]
      : []
  )
  return windows.length > 0
    ? [{ provider: limits.provider, updatedAt: limits.updatedAt, windows }]
    : []
}

// The Usage tab's active login per provider, read from the reading that names it, in the tab's order.
function widgetProviders(snapshot: AccountsSnapshot, t: Translate): UsageWidgetProvider[] {
  return selectHomeUsageSections(snapshot).flatMap((section) =>
    (section.id === 'other' ? section.cards : section.cards.filter((card) => card.active)).flatMap(
      (card) => widgetProvider(card.limits, t)
    )
  )
}

function newestUpdate(providers: readonly UsageWidgetProvider[]): number {
  return Math.max(0, ...providers.map((provider) => provider.updatedAt))
}

/** Live snapshots replace a desktop's entry; an offline desktop keeps its last one until it is unpaired. */
export function buildUsageWidgetSummary(input: {
  hosts: readonly { id: string; name: string }[]
  liveSnapshots: Readonly<Record<string, AccountsSnapshot>>
  previous: UsageWidgetSummary | null
  t: Translate
}): UsageWidgetSummary {
  const previousById = new Map(input.previous?.hosts.map((host) => [host.id, host]))
  const hosts = input.hosts.flatMap((host): UsageWidgetHost[] => {
    const snapshot = input.liveSnapshots[host.id]
    const providers = snapshot
      ? widgetProviders(snapshot, input.t)
      : previousById.get(host.id)?.providers
    return providers && providers.length > 0
      ? [
          {
            id: host.id,
            name: host.name,
            online: snapshot !== undefined,
            snapshotAt: newestUpdate(providers),
            providers
          }
        ]
      : []
  })
  return { version: 2, hosts }
}

function fromLegacy(legacy: z.infer<typeof LegacySummarySchema>, t: Translate): UsageWidgetSummary {
  const legacyWindow = (
    kind: 'session' | 'weekly',
    window: z.infer<typeof LegacyWindowSchema> | null
  ): UsageWidgetWindow[] =>
    window
      ? [
          {
            key: `${kind}:0`,
            kind,
            label:
              kind === 'session'
                ? t('accounts.screen.sessionWindow', '5h')
                : t('accounts.screen.weeklyWindow', '7d'),
            usedPercent: window.usedPercent,
            windowMinutes: kind === 'session' ? 300 : 10_080,
            resetsAt: window.resetsAt
          }
        ]
      : []
  return {
    version: 2,
    hosts: legacy.hosts.map((host) => {
      const providers = host.providers.map((provider) => ({
        provider: provider.provider,
        updatedAt: provider.updatedAt,
        windows: [
          ...legacyWindow('session', provider.session),
          ...legacyWindow('weekly', provider.weekly)
        ]
      }))
      return {
        id: host.id,
        name: host.name,
        online: false,
        snapshotAt: newestUpdate(providers),
        providers
      }
    })
  }
}

/** The stored summary, including one the first widget build wrote; null when unreadable. */
export function parseUsageWidgetSummary(
  raw: string | null,
  t: Translate
): UsageWidgetSummary | null {
  if (!raw) {
    return null
  }
  try {
    const value: unknown = JSON.parse(raw)
    const parsed = UsageWidgetSummarySchema.safeParse(value)
    if (parsed.success) {
      return parsed.data
    }
    const legacy = LegacySummarySchema.safeParse(value)
    return legacy.success ? fromLegacy(legacy.data, t) : null
  } catch {
    return null
  }
}
