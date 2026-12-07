import { join } from 'node:path'
import {
  accountsAfterInOrder,
  subscriptionSpentUntil
} from '../../../shared/agent-accounts/next-account-in-order'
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
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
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
    | 'managedAccountDisplayNames'
  >
>

export type AccountCandidate = {
  id: string
  label: string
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

function latestAccountReading(
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null
) {
  return (
    (observations &&
      getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })) ??
    null
  )
}

/** A confirmed sign-out holds until the account signs in again, however old. A `stale-token` 401
 *  may be a lapsed access token the CLI renews on its next run, so it vetoes only while fresh. */
function readingNeedsSignIn(
  provider: OrderedAccountProvider,
  reading: ProviderRateLimits
): boolean {
  const failure = reading.usageMetadata?.failureKind
  return provider === 'claude'
    ? failure === 'missing-credentials'
    : reading.status === 'error' && failure !== 'stale-token' && isCodexUsageSignInRequired(reading)
}

const recoveryModelWindow = (chats: readonly { record: AgentSessionRecord }[]) =>
  chats.some(({ record }) => /^(?:claude-)?fable(?:-|$)/i.test(record.options?.model ?? ''))
    ? 'fableWeekly'
    : undefined

/** First later saved signed-in account in order that can open history and is not cooling down.
 *  A fresh existing observation may veto when it shows spent; unknown is eligible. A signed-out
 *  one vetoes until the account signs in again. */
export async function selectNextHostAccount(input: {
  provider: OrderedAccountProvider
  settings: AccountCandidateSettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  cooldowns: Readonly<Record<string, number>> | undefined
  launchEnv: NodeJS.ProcessEnv
  activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
  affectedChats: readonly { record: AgentSessionRecord; transcriptPath?: string }[]
  now: number
  assertCurrent?: () => void
}): Promise<AccountCandidate | undefined> {
  const { provider, settings, observations, cooldowns, launchEnv, activeAccount, now } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(roster, settings.providerAccountOrder?.[provider])
  const candidates = accountsAfterInOrder(ordered, activeAccount.id)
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
  const modelWindow = recoveryModelWindow(input.affectedChats)
  const names = settings.managedAccountDisplayNames

  for (const account of candidates) {
    input.assertCurrent?.()
    if (paused.has(account.id)) {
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
    const latest = latestAccountReading(observations, login.covered ? null : account.id)
    const reading = latest && now - latest.updatedAt <= STALE_THRESHOLD_MS ? latest : null
    if (subscriptionSpentUntil(reading, modelWindow, now) !== undefined) {
      continue
    }
    const authRejected =
      (latest !== null &&
        readingNeedsSignIn(provider, latest) &&
        account.lastAuthenticatedAt <= latest.updatedAt) ||
      (reading?.usageMetadata?.failureKind === 'stale-token' &&
        account.lastAuthenticatedAt <= reading.updatedAt)
    if (authRejected || (await login.checkLogin?.()) !== true) {
      continue
    }
    history ??= await readRecoveryHistory(provider, input.affectedChats, input.assertCurrent)
    if (history === 'blocked') {
      return undefined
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
      label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email
    }
  }
  return undefined
}
