import { isHostAccountCoolingDown } from '../../../shared/agent-accounts/next-account-in-order'
import { botStartOptions } from '../../bots/chats/bot-start-options'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  RateLimitBucket
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validFallbacks, type BotAgentSetup } from '../../../shared/bots/settings/bot-agent-setup'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getSelectedClaudeAccountIdForTarget } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
type LaunchSettings = ReturnType<Parameters<typeof botStartOptions>[0]>
type ReadUsage = (agent: BotAgentSetup['agent'], model?: string) => ProviderRateLimits | null
type Availability = 'spent' | 'room' | 'unknown'
type Decision = 'primary' | 'defer' | BotAgentSetup

type SubscriptionWindow = RateLimitWindow & Pick<RateLimitBucket, 'remainingFraction'>

function windows(reading: ProviderRateLimits, model?: string): SubscriptionWindow[] {
  if (reading.provider === 'antigravity') {
    // Other buckets on this login pay for different model families.
    const result: SubscriptionWindow[] = []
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
  read: ReadUsage,
  now: number,
  settings: LaunchSettings
): Availability {
  const model = botStartOptions(() => settings, setup, true).model
  const reading = read(setup.agent, model)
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
  const bands = windows(reading, model)
  if (!bands.length) {
    return 'unknown'
  }
  let spent = false
  // A live status line can omit a spent window. A complete account response can
  // legitimately have no active five-hour session. Fable has its own weekly cap.
  let incomplete =
    reading.provider === 'claude' &&
    (!reading.weekly ||
      (!reading.session && meta?.source === 'live-session') ||
      (model?.toLowerCase().includes('fable') === true && !reading.fableWeekly))
  for (const w of bands) {
    const at = w.observedAt ?? reading.updatedAt
    const gemini = reading.provider === 'antigravity'
    const fraction = gemini ? w.remainingFraction : undefined
    if (
      !Number.isFinite(w.usedPercent) ||
      w.usedPercent < 0 ||
      w.usedPercent > 100 ||
      !Number.isFinite(w.windowMinutes) ||
      w.windowMinutes <= 0 ||
      !Number.isFinite(at) ||
      at > reading.updatedAt ||
      (fraction !== undefined && (!Number.isFinite(fraction) || fraction < 0 || fraction > 1))
    ) {
      return 'unknown'
    }
    if (now - at > STALE_THRESHOLD_MS || (w.resetsAt !== null && w.resetsAt <= now)) {
      incomplete = true
      continue
    }
    if (gemini && fraction === 1 && w.usedPercent === 0 && w.resetsAt === null) {
      continue
    }
    if (
      w.resetsAt === null ||
      !Number.isFinite(w.resetsAt) ||
      w.resetsAt > at + (w.windowMinutes + 5) * 60000
    ) {
      return 'unknown'
    }
    if (gemini && fraction === undefined && w.usedPercent === 100) {
      incomplete = true
      continue
    }
    spent ||= fraction !== undefined ? fraction === 0 : w.usedPercent === 100
  }
  return spent ? 'spent' : incomplete ? 'unknown' : 'room'
}

/** A missing reading cannot authorize a new provider or prove that every candidate is spent. */
export function selectRunSetup(
  primary: BotAgentSetup,
  first: BotAgentSetup,
  second: BotAgentSetup | undefined,
  read: ReadUsage,
  now: number,
  settings?: LaunchSettings
): Decision {
  if (
    !validFallbacks(primary, first, second) ||
    subscription(primary, read, now, settings) !== 'spent'
  ) {
    return 'primary'
  }
  let allSpent = true
  for (const choice of second ? [first, second] : [first]) {
    const state = subscription(choice, read, now, settings)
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
    (provider, model) => {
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
        (accountId ? [accountId] : [`${provider}-system-default`, 'system', 'default']).some((id) =>
          paused.has(id)
        ) ||
        isHostAccountCoolingDown(
          provider,
          accountId,
          settings.accountCooldowns?.[provider],
          now,
          model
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
