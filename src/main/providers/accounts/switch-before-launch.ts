import { hostCooldownPayer } from '../../../shared/agent-accounts/account-cooldown-codec'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import {
  deriveAccountQuotaDemand,
  evaluatePayerDemand
} from '../../../shared/agent-accounts/next-account-in-order'
import {
  automaticAccountSwitchAfter,
  proactiveSwitchEnabled,
  finiteTimestamp
} from '../../../shared/settings/host-owned-settings'
import { effectiveProviderCooldowns } from '../../../shared/settings/account-fallback-cooldowns'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { HostAutomaticSwitchAdapterDeps } from '../../runtime/agent-session/installation/automatic-switch-host-adapters'
import { hasClaudeNonSubscriptionSettingsEnv } from './account-recovery-history'
import { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
import { sameAutomaticSwitchSettings } from './automatic-switch-reason'
import { latestAccountReading, resolveNextHostAccount } from './next-account-resolution'
import { launchUsage, matchesLaunchLogin } from './managed-launch-usage'
import { SWITCH_LOCAL_OP_TIMEOUT_MS } from './automatic-switch-onward'

export async function switchManagedAccountBeforeLaunch(
  provider: OrderedAccountProvider,
  deps: HostAutomaticSwitchAdapterDeps,
  model?: string,
  deadline = Date.now() + SWITCH_LOCAL_OP_TIMEOUT_MS,
  compatible = () => true
): Promise<void> {
  const settings = deps.settings()
  const proactive = proactiveSwitchEnabled(settings)
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const activeId = lane.hostId(settings)
  const selection = deps.hostAccountSelection(provider)
  const service = deps.usageRateLimits()
  if (!activeId || !proactive || !selection?.accountMutationIdle() || !service) {
    return
  }
  const now = Date.now()
  if (now >= deadline) {
    return
  }
  const ordered = normalizeProviderAccountOrder(
    lane.accounts(settings) ?? [],
    settings.providerAccountOrder?.[provider]
  )
  const index = ordered.findIndex((a) => a.id === activeId)
  const active = ordered[index]
  if (!active || ordered.length < 2) {
    return
  }
  const observations = service.cachedAccountUsage(provider)
  const revision = service.cachedUsageRevision()
  const cooldowns = effectiveProviderCooldowns(settings, provider, observations, now)
  const floor = automaticAccountSwitchAfter(settings, provider)
  const demand = deriveAccountQuotaDemand({ provider, model })
  const selectionFloor = finiteTimestamp(settings.proactiveSwitchFloors?.[provider])
  const activeReading = service.usageReading(provider)
  const currentUsage = (at: number) => {
    if (
      !activeReading ||
      activeReading !== latestAccountReading(observations, activeId) ||
      activeReading.updatedAt <= Math.max(floor, selectionFloor)
    ) {
      return undefined
    }
    return launchUsage(settings, provider, active, activeReading, model, at)
  }
  if (!currentUsage(now)?.reached) {
    return
  }
  const eligible = (position: number, at: number) => {
    const account = ordered[position]
    const id = account.id
    const reading = latestAccountReading(observations, id)
    const from = currentUsage(at)
    const to = launchUsage(settings, provider, account, reading, model, at)
    if (
      !from?.reached ||
      !to ||
      to.reached ||
      to.peak >= from.peak ||
      !reading ||
      reading.updatedAt <= selectionFloor
    ) {
      return false
    }
    return (
      evaluatePayerDemand(demand, reading, at, {
        auth: account,
        staleMs: STALE_THRESHOLD_MS,
        cd: cooldowns,
        payers: [hostCooldownPayer(provider, id)]
      }).status === 'room'
    )
  }
  const earlySwitchIds = new Set(
    ordered.filter((_, position) => position !== index && eligible(position, now)).map((a) => a.id)
  )
  if (!earlySwitchIds.size) {
    return
  }
  const launchEnv = { ...process.env, ...deps.structuredAgentLaunchEnv(provider, settings) }
  if (
    provider === 'claude' &&
    CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => launchEnv[name]?.trim())
  ) {
    return
  }
  const home = await deps.hostLaunchHome(provider)
  if (
    !home ||
    !isLegacyAgentSessionAccountHome(home) ||
    (provider === 'claude' && (await hasClaudeNonSubscriptionSettingsEnv(home.path))) ||
    !(await matchesLaunchLogin(active, home.path, launchEnv, now))
  ) {
    return
  }
  const current = () => {
    const latest = deps.settings()
    return (
      Date.now() < deadline &&
      compatible() &&
      deps.hostAccountSelection(provider) === selection &&
      deps.usageRateLimits() === service &&
      service.cachedUsageRevision() === revision &&
      latest.automaticAccountFiveHourPercent === settings.automaticAccountFiveHourPercent &&
      latest.automaticAccountWeeklyPercent === settings.automaticAccountWeeklyPercent &&
      latest.proactiveSwitchFloors?.[provider] === settings.proactiveSwitchFloors?.[provider] &&
      sameAutomaticSwitchSettings(provider, settings, latest, lane)
    )
  }
  if (!current()) {
    return
  }
  const next = await resolveNextHostAccount({
    provider,
    settings,
    launchEnv,
    observations,
    cooldowns,
    now,
    earlySwitchIds,
    activeAccount: { id: activeId, home: home.path },
    affectedChats: [{ accountHome: home, model }],
    skipHistoryCheck: true
  })
  if (!('candidate' in next) || !current()) {
    return
  }
  const id = next.candidate.id
  const position = ordered.findIndex((a) => a.id === id)
  await selection.selectHostAccountIfIdle(
    id,
    (idle) => {
      if (!idle() || !current() || !eligible(position, Date.now())) {
        throw new Error('Launch account selection superseded')
      }
    },
    true
  )
}
