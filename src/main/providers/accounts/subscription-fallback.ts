import { botStartOptions } from '../../bots/bot-start-options'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validFallbacks, type BotAgentSetup } from '../../../shared/bots/bot-agent-setup'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getSelectedClaudeAccountIdForTarget } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
type LaunchSettings = ReturnType<Parameters<typeof botStartOptions>[0]>
type Availability = 'spent' | 'room' | 'unknown'
type Decision = 'primary' | 'defer' | BotAgentSetup

function windows(reading: ProviderRateLimits, model?: string): RateLimitWindow[] {
  if (reading.provider === 'antigravity') {
    // Other buckets on this login pay for different model families.
    const result: RateLimitWindow[] = []
    for (const id of ['gemini-weekly', 'gemini-5h']) {
      const matches = reading.buckets?.filter((b) => b.id === id)
      if (matches?.length !== 1) {
        return []
      }
      result.push(matches[0])
    }
    return result
  }
  const base = [reading.session, reading.weekly, reading.monthly].filter((w) => !!w)
  if (base.length && model?.toLowerCase().includes('fable') && reading.fableWeekly) {
    base.push(reading.fableWeekly)
  }
  return base
}

function subscription(
  setup: BotAgentSetup,
  reading: ProviderRateLimits | null,
  now: number,
  settings: LaunchSettings
): Availability {
  const meta = reading?.usageMetadata
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error ||
    reading.provider !== setup.agent ||
    meta?.apiKeyBilling ||
    meta?.authFailureAccount ||
    meta?.failureKind ||
    meta?.unverifiableOwner ||
    (meta?.retryAtMs ?? 0) > now ||
    !Number.isFinite(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS
  ) {
    return 'unknown'
  }
  const bands = windows(reading, botStartOptions(() => settings, setup, true).model)
  if (
    !bands.length ||
    bands.some(
      (w) =>
        !Number.isFinite(w.usedPercent) ||
        w.usedPercent < 0 ||
        w.usedPercent > 100 ||
        !Number.isFinite(w.windowMinutes) ||
        w.windowMinutes <= 0 ||
        w.resetsAt === null ||
        !Number.isFinite(w.resetsAt) ||
        w.resetsAt <= now ||
        w.resetsAt > reading.updatedAt + (w.windowMinutes + 5) * 60000
    )
  ) {
    return 'unknown'
  }
  return bands.some((w) => w.usedPercent === 100) ? 'spent' : 'room'
}

/** A missing reading cannot authorize a new provider or prove that every candidate is spent. */
export function selectRunSetup(
  primary: BotAgentSetup,
  first: BotAgentSetup,
  second: BotAgentSetup | undefined,
  read: (agent: BotAgentSetup['agent']) => ProviderRateLimits | null,
  now: number,
  settings?: LaunchSettings
): Decision {
  if (
    !validFallbacks(primary, first, second) ||
    subscription(primary, read(primary.agent), now, settings) !== 'spent'
  ) {
    return 'primary'
  }
  let allSpent = true
  for (const choice of second ? [first, second] : [first]) {
    const state = subscription(choice, read(choice.agent), now, settings)
    if (state === 'room') {
      return choice
    }
    if (state !== 'spent') {
      allSpent = false
    }
  }
  return allSpent ? 'defer' : 'primary'
}

export function chooseSubscription(
  runtime: OrcaRuntimeService,
  primary: BotAgentSetup,
  first: BotAgentSetup,
  second?: BotAgentSetup
): Decision {
  const now = Date.now()
  const settings: AccountSwitchSettings & LaunchSettings = runtime.requireStore().getSettings()
  return selectRunSetup(
    primary,
    first,
    second,
    (provider) => {
      if (provider === 'antigravity') {
        if (
          readPausedAccountIds(settings, provider).size ||
          Object.values(settings.accountCooldowns?.[provider] ?? {}).some((until) => until > now)
        ) {
          return null
        }
        return runtime.subscriptionReadings()?.cachedHostGeminiUsage() ?? null
      }
      if (provider !== 'claude' && provider !== 'codex') {
        return null
      }
      const accountId =
        provider === 'claude'
          ? getSelectedClaudeAccountIdForTarget(settings)
          : normalizeCodexRuntimeSelection(settings).host
      const paused = readPausedAccountIds(settings, provider)
      if (
        (accountId ? [accountId] : [`${provider}-system-default`, 'system', 'default']).some(
          (id) => paused.has(id) || (settings.accountCooldowns?.[provider]?.[id] ?? 0) > now
        )
      ) {
        return null
      }
      const usage = runtime.subscriptionReadings()?.cachedAccountUsage(provider)
      return usage
        ? getObservedAccountUsage(usage, { accountId, runtime: 'host', wslDistro: null })
        : null
    },
    now,
    settings
  )
}
