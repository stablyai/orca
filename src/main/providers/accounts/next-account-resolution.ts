import { join } from 'node:path'
import { subscriptionSpentUntil } from '../../../shared/agent-accounts/next-account-in-order'
import {
  accountSwitchCandidates,
  isAccountInReserve
} from '../../../shared/agent-accounts/account-tier-order'
import { hasVerifiedAccountRoom } from '../../../shared/agent-accounts/account-tier-burn'
import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  modelUsageWindow,
  type ModelUsageWindow
} from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { canonicalPath, readRecoveryHistory } from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'

export type AccountCandidateSettings = Partial<
  Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'providerAccountOrder'
    | 'pausedAccounts'
    | 'providerAccountTiers'
    | 'reserveAllowed'
    | 'managedAccountDisplayNames'
  >
>

export type AccountCandidate = {
  id: string
  label: string
  reserveCrunch?: true
  /** No account had room for the chats' model: this one has room for their fallback model. */
  modelFallback?: true
}

export function hostCooldownAccountKey(
  provider: OrderedAccountProvider,
  accountId: string | null,
  coveredBySystemDefault = false
): string {
  return coveredBySystemDefault || accountId === null
    ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    : accountId
}

function freshAccountReading(
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null,
  now: number
) {
  const reading =
    observations &&
    getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })
  return reading && now - reading.updatedAt <= STALE_THRESHOLD_MS ? reading : null
}

const recoveryModelWindow = (
  provider: OrderedAccountProvider,
  chats: readonly { record: AgentSessionRecord }[]
): ModelUsageWindow | undefined =>
  chats
    .map(({ record }) => modelUsageWindow(provider, record.options?.model))
    .find((window) => window !== undefined)

/** Finds a signed-in account with reachable history at an existing quota switch point. */
export async function selectNextHostAccount(input: {
  provider: OrderedAccountProvider
  settings: AccountCandidateSettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  cooldowns: Readonly<Record<string, number>> | undefined
  launchEnv: NodeJS.ProcessEnv
  activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
  affectedChats: readonly { record: AgentSessionRecord; transcriptPath?: string }[]
  /** The model every model-metered chat falls back to when no account has room for its own. */
  fallbackModel?: string | undefined
  now: number
  assertCurrent?: () => void
}): Promise<AccountCandidate | undefined> {
  const { provider, settings, observations, cooldowns, launchEnv, activeAccount, now } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(roster, settings.providerAccountOrder?.[provider])
  const tiers = settings.providerAccountTiers?.[provider]
  const reserveAllowed = settings.reserveAllowed?.[provider] === true
  const candidates = accountSwitchCandidates(ordered, activeAccount.id, tiers)
  if (!candidates.length) {
    return undefined
  }
  const paused = readPausedAccountIds(settings, provider)
  let history: Awaited<ReturnType<typeof readRecoveryHistory>> | undefined
  let currentHome: string | undefined
  const sourceKey = hostCooldownAccountKey(
    provider,
    activeAccount.id,
    activeAccount.coveredBySystemDefault
  )
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  const resolveHome = memoizeStringResult(canonicalPath, 2 * roster.length)
  const modelWindow = recoveryModelWindow(provider, input.affectedChats)
  const names = settings.managedAccountDisplayNames
  const fallbackWindow = modelUsageWindow(provider, input.fallbackModel)
  const preferred = await pick(modelWindow)
  if (
    preferred !== undefined ||
    !input.fallbackModel ||
    modelWindow === undefined ||
    fallbackWindow === modelWindow
  ) {
    return preferred || undefined
  }
  const fallback = await pick(fallbackWindow)
  return fallback ? { ...fallback, modelFallback: true } : undefined

  /** Null: the chats' history cannot be read, so no account can open them. */
  async function pick(
    modelWindow: ModelUsageWindow | undefined
  ): Promise<AccountCandidate | null | undefined> {
    let allPrimarySpent = true
    for (const account of candidates) {
      input.assertCurrent?.()
      if (paused.has(account.id)) {
        continue
      }
      const reserve = isAccountInReserve(tiers, account.id)
      if (reserve && !reserveAllowed && !allPrimarySpent) {
        continue
      }
      const runtime =
        'managedAuthPath' in account ? account.managedAuthRuntime : account.managedHomeRuntime
      const canReadLogin =
        runtime !== 'wsl' &&
        (provider !== 'claude' || router !== undefined) &&
        !('managedHomePath' in account && parseWslUncPath(account.managedHomePath))
      if (!canReadLogin) {
        continue
      }
      const login =
        'managedHomePath' in account
          ? {
              home: account.managedHomePath,
              checkLogin: () => hasCodexSubscription(account),
              covered: false
            }
          : await readClaudeLogin?.(account)
      if (!login) {
        continue
      }
      const candidateKey = hostCooldownAccountKey(provider, account.id, login.covered)
      if (candidateKey === sourceKey || (cooldowns?.[candidateKey] ?? 0) > now) {
        continue
      }
      currentHome ??=
        (await canonicalPath(activeAccount.home)) ??
        normalizeRuntimePathForComparison(activeAccount.home)
      if (
        currentHome === normalizeRuntimePathForComparison(login.home) ||
        currentHome === (await resolveHome(login.home))
      ) {
        continue
      }
      const reading = freshAccountReading(observations, login.covered ? null : account.id, now)
      if (subscriptionSpentUntil(reading, modelWindow, now) !== undefined) {
        continue
      }
      if (!reserve) {
        allPrimarySpent = false
      }
      // A model's own window is only known from a fresh reading; an unread account is no target.
      if ((tiers || modelWindow) && !hasVerifiedAccountRoom(reading, now, modelWindow)) {
        continue
      }
      const failure = reading?.usageMetadata?.failureKind
      const authRejected =
        (failure === 'stale-token' || failure === 'missing-credentials') &&
        reading !== null &&
        account.lastAuthenticatedAt <= reading.updatedAt
      if (authRejected || (await login.checkLogin?.()) !== true) {
        continue
      }
      history ??= await readRecoveryHistory(provider, input.affectedChats, input.assertCurrent)
      if (history === 'blocked') {
        return null
      }
      const canOpen =
        history === 'reachable' ||
        (typeof history === 'object' &&
          history.projects === (await resolveHome(join(login.home, 'projects'))))
      if (!canOpen) {
        continue
      }
      return {
        id: account.id,
        label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email,
        ...(reserve && !reserveAllowed ? { reserveCrunch: true } : {})
      }
    }
    return undefined
  }
}
