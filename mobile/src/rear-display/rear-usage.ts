import { getDisplayedUsagePercentage } from '../../../src/shared/agent-usage/display/usage-percentage-display'
import { getUsageWindowSections } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import { validResetAt } from '../../../src/shared/agent-usage/rate-limits/rate-limit-reset-format'
import type { AccountsSnapshot, ProviderRateLimits } from '../accounts/accounts-snapshot'
import { getOtherUsageProviders } from '../accounts/usage/usage-selectors'
import { selectHomeUsageCards } from '../home/tabs/home-usage-cards'

export type UsageProvider = 'claude' | 'codex' | 'antigravity'
export const usagePlans = [
  'free',
  'plus',
  'pro',
  'Pro Lite',
  'team',
  'business',
  'enterprise',
  'max',
  'ultra'
] as const
export type RearMeter = {
  id: string
  model: 'Gemini' | 'Claude / GPT' | 'Claude' | 'GPT' | 'Fable' | 'MCP' | null
  minutes: number
  remaining: number
  resetsAt: number | null
}
export type RearUsageGroup = {
  provider: UsageProvider
  plan: (typeof usagePlans)[number] | null
  state: 'ready' | 'loading' | 'unsupported' | 'unavailable' | 'unverified' | 'stale'
  meters: RearMeter[]
}

// The rear panel may stay visible on the lock screen. Only known labels may cross this boundary.
function modelName(group: unknown): RearMeter['model'] {
  if (typeof group !== 'string') {
    return null
  }
  if (/gemini/i.test(group)) {
    return 'Gemini'
  }
  if (/claude/i.test(group)) {
    return /gpt/i.test(group) ? 'Claude / GPT' : 'Claude'
  }
  if (/gpt/i.test(group)) {
    return 'GPT'
  }
  return null
}

function usageGroup(provider: UsageProvider, limits: ProviderRateLimits | null): RearUsageGroup {
  const group: RearUsageGroup = { provider, plan: null, state: 'unavailable', meters: [] }
  if (!limits) {
    return group
  }
  if (limits.usageMetadata?.unverifiableOwner) {
    return { ...group, state: 'unverified' }
  }
  if (limits.usageMetadata?.unsupportedUsage) {
    return { ...group, state: 'unsupported' }
  }
  if (limits.status === 'unavailable') {
    return group
  }
  const plan = typeof limits.planType === 'string' ? limits.planType.toLowerCase() : ''
  group.plan = usagePlans.find((name) => name.toLowerCase().replace(' ', '') === plan) ?? null
  const occurrences = new Map<string, number>()
  for (const section of getUsageWindowSections(limits)) {
    if (!section.window) {
      continue
    }
    const window = section.window
    const model =
      section.kind === 'bucket'
        ? (modelName('group' in window ? window.group : null) ?? modelName(section.name))
        : section.kind === 'fableWeekly'
          ? 'Fable'
          : section.kind === 'mcp'
            ? 'MCP'
            : null
    const minutes = window.windowMinutes || (section.kind === 'weekly' ? 10080 : 0)
    // Distinguish buckets that share a public label without retaining private provider names.
    const identity = [section.kind, model, minutes].join('/')
    const occurrence = (occurrences.get(identity) ?? 0) + 1
    occurrences.set(identity, occurrence)
    group.meters.push({
      id: identity + '/' + String(occurrence),
      model,
      minutes,
      remaining: getDisplayedUsagePercentage(window.usedPercent, 'remaining'),
      resetsAt: validResetAt(window.resetsAt)
    })
  }
  if (group.meters.length) {
    group.state = limits.status === 'error' ? 'stale' : 'ready'
  } else if (limits.status === 'fetching' || limits.status === 'idle') {
    group.state = 'loading'
  }
  return group
}

export function rearUsage(snapshot: AccountsSnapshot): RearUsageGroup[] {
  // Use the active login's attributed readings, including the host/WSL distinction.
  const managed = (provider: 'claude' | 'codex'): RearUsageGroup => {
    const selected = selectHomeUsageCards(snapshot, provider).find((card) => card.active)
    const group = usageGroup(provider, selected?.limits ?? null)
    const reported = snapshot.rateLimits[provider]
    // Older hosts can send numbers without identifying the account that owns them.
    if (
      !selected?.limits &&
      reported &&
      (reported.usageMetadata?.unverifiableOwner ||
        getUsageWindowSections(reported).some((section) => section.window))
    ) {
      return { ...group, state: 'unverified' }
    }
    return group
  }
  const antigravity = getOtherUsageProviders(snapshot).find((p) => p.provider === 'antigravity')
  return [managed('claude'), managed('codex'), usageGroup('antigravity', antigravity ?? null)]
}

// Associate windows by model and duration. Missing readings must never inherit a neighbour's value.
export function antigravityRows(meters: RearMeter[]) {
  const grouped = new Map<NonNullable<RearMeter['model']>, Map<number, RearMeter>>()
  const windows = new Set<number>()
  for (const meter of meters) {
    if (!meter.model || ![300, 10080].includes(meter.minutes)) {
      return null
    }
    const row = grouped.get(meter.model) ?? new Map<number, RearMeter>()
    if (row.has(meter.minutes)) {
      return null
    }
    row.set(meter.minutes, meter)
    grouped.set(meter.model, row)
    windows.add(meter.minutes)
  }
  return windows.size === 2 ? Array.from(grouped) : null
}
