import { botStartOptions } from '../bots/bot-start-options'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-account-switch'
import { subscriptionSpentUntil } from '../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  BotAgentSetupSchema,
  botOnSetup,
  type BotAgentSetup
} from '../../shared/bots/bot-agent-setup'
import { readPausedAccountIds } from '../../shared/settings/paused-accounts'
import { getSelectedClaudeAccountIdForTarget } from '../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../codex-accounts/account-management/runtime-selection'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationBotLauncher } from './launch/automation-launch'

type Provider = 'claude' | 'codex'
type Request = Parameters<AutomationBotLauncher>[0]
type LaunchSettings = ReturnType<Parameters<typeof botStartOptions>[0]>

function subscription(
  setup: BotAgentSetup,
  reading: ProviderRateLimits | null,
  now: number,
  settings: LaunchSettings
) {
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.provider !== setup.agent ||
    reading.usageMetadata?.apiKeyBilling ||
    !Number.isFinite(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS
  ) {
    return 'unknown'
  }
  const model = botStartOptions(() => settings, setup, true).model
  const fable = model?.toLowerCase().includes('fable')
  if (subscriptionSpentUntil(reading, fable ? 'fableWeekly' : undefined, now) !== undefined) {
    return 'spent'
  }
  const windows = [
    reading.session,
    reading.weekly,
    reading.monthly,
    fable && reading.fableWeekly
  ].filter((w) => !!w)
  return windows.length &&
    windows.every(
      (w) => w.usedPercent >= 0 && w.usedPercent < 100 && (w.resetsAt === null || w.resetsAt > now)
    )
    ? 'room'
    : 'unknown'
}

export function shouldUseAutomationFallback(
  primary: BotAgentSetup,
  fallback: BotAgentSetup,
  read: (provider: Provider) => ProviderRateLimits | null,
  now: number,
  settings?: LaunchSettings
): boolean {
  const from = primary.agent
  const to = fallback.agent
  if (
    (from !== 'claude' && from !== 'codex') ||
    (to !== 'claude' && to !== 'codex') ||
    from === to
  ) {
    return false
  }
  return (
    subscription(primary, read(from), now, settings) === 'spent' &&
    subscription(fallback, read(to), now, settings) === 'room'
  )
}

// Resolve once before opening a fresh chat. A dispatched turn can already have side effects.
export function withRunFallback(runtime: OrcaRuntimeService, request: Request): Request {
  const { automation, target } = request
  if (
    !automation.bot?.fallbackSetup ||
    target.runsIn !== 'new' ||
    automation.bot.chat ||
    automation.bot.home ||
    request.run.event?.threadOwner
  ) {
    return request
  }
  const fallback = BotAgentSetupSchema.safeParse(automation.bot.fallbackSetup)
  if (!fallback.success) {
    return request
  }
  const now = Date.now()
  const settings: AccountSwitchSettings & LaunchSettings = runtime.requireStore().getSettings()
  const read = (provider: Provider) => {
    const accountId =
      provider === 'claude'
        ? getSelectedClaudeAccountIdForTarget(settings)
        : normalizeCodexRuntimeSelection(settings).host
    if (
      accountId &&
      (readPausedAccountIds(settings, provider).has(accountId) ||
        (settings.accountCooldowns?.[provider]?.[accountId] ?? 0) > now)
    ) {
      return null
    }
    const usage = runtime.cachedSubscriptionUsage(provider)
    return usage
      ? getObservedAccountUsage(usage, { accountId, runtime: 'host', wslDistro: null })
      : null
  }
  if (!shouldUseAutomationFallback(target.bot, fallback.data, read, now, settings)) {
    return request
  }
  return { ...request, target: { ...target, bot: botOnSetup(target.bot, fallback.data) } }
}
