import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { isFableModel } from '../../../shared/agent-accounts/next-account-in-order'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomaticAccountSwitchSettings } from '../../../shared/settings/host-owned-settings'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { canonicalPath } from './account-recovery-history'
import { claudeRecoveryLogin, resolveCandidateLogin } from './next-account-sign-in'

type Account = ClaudeManagedAccount | CodexManagedAccount
const NO_PAUSED_ACCOUNTS = new Set<string>()

function knownWindow(
  window: RateLimitWindow | null | undefined,
  minutes: number,
  now: number,
  observedAt: number
): window is RateLimitWindow {
  return (
    !!window &&
    !window.estimated &&
    window.windowMinutes === minutes &&
    Number.isFinite(window.usedPercent) &&
    window.usedPercent >= 0 &&
    window.usedPercent <= 100 &&
    window.resetsAt !== null &&
    Number.isSafeInteger(window.resetsAt) &&
    window.resetsAt > now &&
    window.resetsAt <= observedAt + (minutes + 1) * 60_000
  )
}

function trustedLaunchReading(
  provider: OrderedAccountProvider,
  account: Account,
  reading: ProviderRateLimits | null,
  now: number
): reading is ProviderRateLimits {
  const metadata = reading?.usageMetadata
  const slot = metadata?.readingAccount
  return !(
    reading?.provider !== provider ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    slot?.accountId !== account.id ||
    slot.runtime !== 'host' ||
    slot.wslDistro !== null ||
    (metadata?.attemptedAccount &&
      (metadata.attemptedAccount.wslDistro !== null ||
        !isSameUsageSlot(slot, metadata.attemptedAccount))) ||
    metadata?.lastSuccessfulSource === 'live-session' ||
    metadata?.source === 'live-session' ||
    metadata?.failureKind ||
    metadata?.authFailureAccount ||
    metadata?.signedOutAt !== undefined ||
    metadata?.apiKeyBilling ||
    metadata?.unverifiableOwner ||
    metadata?.ownerNotSetUp ||
    (provider === 'claude' &&
      metadata?.authProvenance !== undefined &&
      metadata.authProvenance !== `profile:${account.id}`) ||
    metadata?.unsupportedUsage ||
    !Number.isSafeInteger(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > STALE_THRESHOLD_MS ||
    !Number.isFinite(account.lastAuthenticatedAt) ||
    reading.updatedAt < Math.max(account.createdAt, account.lastAuthenticatedAt) ||
    (account.signedOutAt !== undefined && account.signedOutAt >= account.lastAuthenticatedAt) ||
    switchDestinationBlock(account, NO_PAUSED_ACCOUNTS)
  )
}

export function launchUsage(
  settings: AutomaticAccountSwitchSettings,
  provider: OrderedAccountProvider,
  account: Account,
  reading: ProviderRateLimits | null,
  model: string | undefined,
  now: number
) {
  if (
    !trustedLaunchReading(provider, account, reading, now) ||
    !knownWindow(reading.session, 300, now, reading.updatedAt) ||
    !knownWindow(reading.weekly, 10080, now, reading.updatedAt)
  ) {
    return undefined
  }
  const session = reading.session.usedPercent
  let weekly = reading.weekly.usedPercent
  if (provider === 'claude' && isFableModel(model)) {
    if (!knownWindow(reading.fableWeekly, 10080, now, reading.updatedAt)) {
      return undefined
    }
    weekly = Math.max(weekly, reading.fableWeekly.usedPercent)
  }
  return {
    peak: Math.max(session, weekly),
    reached:
      session >= (settings.automaticAccountFiveHourPercent ?? Infinity) ||
      weekly >= (settings.automaticAccountWeeklyPercent ?? Infinity)
  }
}

export async function matchesLaunchLogin(
  account: Account,
  home: string,
  launchEnv: NodeJS.ProcessEnv,
  now: number
): Promise<boolean> {
  const router = 'managedHomePath' in account ? undefined : getClaudeProfileRouter()
  const login = await resolveCandidateLogin({
    account,
    router,
    launchEnv,
    now,
    readClaudeLogin: router && claudeRecoveryLogin(router, launchEnv),
    resolveHome: canonicalPath,
    reuseEvidence: false
  })
  if (!login || login.covered || !login.checkLogin) {
    return false
  }
  const path = await login.canonicalHome()
  return !!path && path === (await canonicalPath(home)) && (await login.checkLogin())
}
