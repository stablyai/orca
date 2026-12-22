import * as z from 'zod'
import type {
  AccountsSnapshot,
  ProviderRateLimits,
  RateLimitWindow
} from '../../accounts/accounts-snapshot'
import {
  getActiveProviderRateLimits,
  getOtherUsageProviders
} from '../../accounts/usage/usage-selectors'
import { resolveUsageWindowRows } from '../../accounts/usage/usage-window-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import { selectHomeUsageSections } from '../tabs/home-usage-cards'
import { usageAccountLabels } from './usage-account-label'

const UsageWidgetWindowSchema = z.object({
  usedPercent: z.number(),
  resetsAt: z.number().nullable()
})

const UsageWidgetSummarySchema = z.object({
  hosts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      providers: z.array(
        z.object({
          provider: z.string().min(1),
          updatedAt: z.number(),
          session: UsageWidgetWindowSchema.nullable(),
          weekly: UsageWidgetWindowSchema.nullable(),
          // The most used limit besides those two, such as a model's own weekly or a monthly one.
          other: UsageWidgetWindowSchema.extend({ label: z.string() }).optional(),
          // Set only when the provider has several logins; a null label is System default.
          account: z
            .object({ id: z.string(), label: z.string().nullable(), current: z.boolean() })
            .optional()
        })
      )
    })
  )
})

/** What the widget may know about each desktop: no full emails or org names leave the app. */
export type UsageWidgetSummary = z.infer<typeof UsageWidgetSummarySchema>
type UsageWidgetHost = UsageWidgetSummary['hosts'][number]
type UsageWidgetProvider = UsageWidgetHost['providers'][number]

function widgetWindow(
  window: RateLimitWindow | null
): z.infer<typeof UsageWidgetWindowSchema> | null {
  return window ? { usedPercent: window.usedPercent, resetsAt: window.resetsAt } : null
}

function sameWindow(left: RateLimitWindow, right: RateLimitWindow | null): boolean {
  return left.usedPercent === right?.usedPercent && left.resetsAt === right.resetsAt
}

function otherLimit(limits: ProviderRateLimits, t: Translate): UsageWidgetProvider['other'] {
  let most: UsageWidgetProvider['other']
  for (const { window, label } of resolveUsageWindowRows(limits, t)) {
    // Some providers repeat a 5-hour or weekly limit as a named one.
    if (!window || sameWindow(window, limits.session) || sameWindow(window, limits.weekly)) {
      continue
    }
    if (!most || window.usedPercent > most.usedPercent) {
      most = { label, usedPercent: window.usedPercent, resetsAt: window.resetsAt }
    }
  }
  return most
}

// A provider that reports no limit at all is left out.
function widgetProvider(limits: ProviderRateLimits | null, t: Translate): UsageWidgetProvider[] {
  if (!limits || limits.updatedAt <= 0) {
    return []
  }
  const session = widgetWindow(limits.session)
  const weekly = widgetWindow(limits.weekly)
  const other = otherLimit(limits, t)
  return session || weekly || other
    ? [
        {
          provider: limits.provider,
          updatedAt: limits.updatedAt,
          session,
          weekly,
          ...(other ? { other } : {})
        }
      ]
    : []
}

// Every login the Usage tab lists, in its order.
function widgetProviders(snapshot: AccountsSnapshot, t: Translate): UsageWidgetProvider[] {
  const accountProviders = selectHomeUsageSections(snapshot).flatMap((section) => {
    if (section.id === 'other') {
      return []
    }
    const labels = usageAccountLabels(snapshot[section.id].accounts)
    const logins = section.cards.flatMap((card) =>
      widgetProvider(card.limits, t).map((provider) => ({
        ...provider,
        account: {
          id: card.key,
          label: card.accountId === null ? null : (labels.get(card.accountId) ?? null),
          current: card.active
        }
      }))
    )
    // Older desktops don't say whose reading it is; it is the login in use.
    return logins.length > 0 && section.cards.length > 1
      ? logins
      : widgetProvider(getActiveProviderRateLimits(snapshot, section.id), t)
  })
  return [
    ...accountProviders,
    ...getOtherUsageProviders(snapshot).flatMap((limits) => widgetProvider(limits, t))
  ]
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
    return providers && providers.length > 0 ? [{ id: host.id, name: host.name, providers }] : []
  })
  return { hosts }
}

export function parseUsageWidgetSummary(raw: string | null): UsageWidgetSummary | null {
  if (!raw) {
    return null
  }
  try {
    const parsed = UsageWidgetSummarySchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
