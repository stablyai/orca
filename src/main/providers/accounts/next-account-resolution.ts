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
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { modelUsageWindow } from '../../../shared/agent-session/options/model-fallback/chat-model-fallback'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AccountCooldown } from '../../../shared/settings/account-cooldown-record'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  canonicalPath,
  readRecoveryHistory,
  type RecoveryHistorySubject
} from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import {
  STALE_THRESHOLD_MS,
  type SwitchAccountCheckResult
} from '../../rate-limits/service/service-types'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'
import { accountCooldownHolds, cutWindowFound, type WalledWindow } from './account-cooldown-hold'
import {
  pickAutomaticSwitchSkipReason,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'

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

const recoveryModelWindow = (provider: string, chats: readonly RecoveryHistorySubject[]) =>
  chats
    .map((entry) => entry.record?.options?.model ?? ('model' in entry ? entry.model : undefined))
    .map((model) => modelUsageWindow(provider, model))
    .find(Boolean)

export type RejectedAccountCandidate = {
  id: string
  signedOutAt: number
}

export type NextHostAccountResolution =
  // cutWindow: the cut walled only that model window on the current login (the cooldown keeps it).
  | ({ candidate: AccountCandidate; rejected?: RejectedAccountCandidate[] } & WalledWindow)
  | {
      reason: AutomaticAccountSwitchSkipReason
      rejected?: RejectedAccountCandidate[]
      couldNotCheck?: true
    }

/** First later saved signed-in account in order that can open history and is not cooling down.
 *  A fresh existing observation may veto when it shows spent; unknown is eligible. A signed-out
 *  one vetoes until the account signs in again. With `modelFallback`, when no account has room
 *  for the chats' model, the first one whose only spent window is that model's own is taken. */
export async function resolveNextHostAccount(input: {
  provider: OrderedAccountProvider
  settings: AccountCandidateSettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  cooldowns: Readonly<Record<string, AccountCooldown>> | undefined
  launchEnv: NodeJS.ProcessEnv
  activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
  affectedChats: readonly RecoveryHistorySubject[]
  now: number
  assertCurrent?: () => void
  verifyAccount?: (
    accountId: string,
    lastAuthenticatedAt: number
  ) => Promise<SwitchAccountCheckResult>
  liveAccountHomes?: readonly string[]
  /** The chats on a model with its own usage window may continue on another model instead. */
  modelFallback?: boolean
}): Promise<NextHostAccountResolution> {
  const { provider, settings, observations, cooldowns, launchEnv, activeAccount, now } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(roster, settings.providerAccountOrder?.[provider])
  const candidates = accountsAfterInOrder(ordered, activeAccount.id)
  if (!candidates.length) {
    return { reason: 'no-other-account' }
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
  let fallback: AccountCandidate | undefined
  // Only the model's own window is spent, and no earlier account serves the fallback.
  const fallbackOnly = (r: Parameters<typeof subscriptionSpentUntil>[0]) =>
    input.modelFallback && !fallback && subscriptionSpentUntil(r, undefined, now) === undefined
  const names = settings.managedAccountDisplayNames
  const activeId = activeAccount.coveredBySystemDefault ? null : activeAccount.id
  const found = cutWindowFound(latestAccountReading(observations, activeId), modelWindow, now)
  const flags = {
    historyBlocked: false,
    coolingDown: false,
    notSignedIn: false,
    couldNotCheck: false,
    paused: false
  }
  const rejected: RejectedAccountCandidate[] = []
  const normalizedLiveHomes = input.liveAccountHomes?.length
    ? new Set(input.liveAccountHomes.map(normalizeRuntimePathForComparison))
    : undefined
  const canonicalLiveHomes = new Set<string>()
  let canonicalizedLiveCount = 0
  const isLiveHome = async (candidateHome: string): Promise<boolean> => {
    const raw = input.liveAccountHomes
    if (!raw?.length || !normalizedLiveHomes) {
      return false
    }
    if (normalizedLiveHomes.has(normalizeRuntimePathForComparison(candidateHome))) {
      return true
    }
    const candidateCanon = await resolveHome(candidateHome)
    if (!candidateCanon) {
      return false
    }
    if (canonicalLiveHomes.has(candidateCanon)) {
      return true
    }
    while (canonicalizedLiveCount < raw.length) {
      input.assertCurrent?.()
      const liveCanon = await resolveHome(raw[canonicalizedLiveCount++])
      if (liveCanon) {
        canonicalLiveHomes.add(liveCanon)
        if (liveCanon === candidateCanon) {
          return true
        }
      }
    }
    return false
  }

  for (const account of candidates) {
    input.assertCurrent?.()
    const runtime =
      'managedAuthPath' in account ? account.managedAuthRuntime : account.managedHomeRuntime
    const canReadLogin =
      runtime !== 'wsl' &&
      (provider !== 'claude' || router !== undefined) &&
      !('managedHomePath' in account && parseWslUncPath(account.managedHomePath))
    if (!canReadLogin) {
      continue
    }
    if (paused.has(account.id)) {
      flags.paused = true
      continue
    }
    if (account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt) {
      flags.notSignedIn = true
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
      flags.notSignedIn = true
      continue
    }
    const candidateKey = hostCooldownAccountKey(provider, account.id, login.covered)
    if (candidateKey === sourceKey) {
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
    if (accountCooldownHolds(cooldowns?.[candidateKey], modelWindow, reading, now)) {
      flags.coolingDown = true
      continue
    }
    let modelSpent = subscriptionSpentUntil(reading, modelWindow, now) !== undefined
    flags.coolingDown ||= modelSpent
    if (modelSpent && !fallbackOnly(reading)) {
      continue
    }
    // A sign-out holds until the account signs in again, however old; a `stale-token` 401 may be a
    // lapsed access token the CLI renews on its next run, so it vetoes only while fresh.
    const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
    const authRejected =
      (signedOutAt !== undefined && account.lastAuthenticatedAt <= signedOutAt) ||
      (reading?.usageMetadata?.failureKind === 'stale-token' &&
        account.lastAuthenticatedAt <= reading.updatedAt)
    if (authRejected || (await login.checkLogin?.()) !== true) {
      flags.notSignedIn = true
      continue
    }
    history ??= await readRecoveryHistory(provider, input.affectedChats, input.assertCurrent)
    if (history === 'blocked') {
      return { reason: 'history-cannot-move' }
    }
    const canOpen =
      history === 'reachable' ||
      (typeof history === 'object' &&
        history.projects === (await resolveHome(join(login.home, 'projects'))))
    if (!canOpen) {
      flags.historyBlocked = true
      continue
    }
    // A live chat on the login proves its sign-in, not room in a model's own window.
    const live =
      !input.verifyAccount || reading?.status === 'ok' || login.covered
        ? undefined
        : await isLiveHome(login.home)
    if (input.verifyAccount && (live === false || (live && modelWindow))) {
      const check = await input.verifyAccount(account.id, account.lastAuthenticatedAt)
      input.assertCurrent?.()
      if (!live && check.kind === 'rejected') {
        rejected.push({ id: account.id, signedOutAt: check.signedOutAt })
        flags.notSignedIn = true
        continue
      }
      if (!live && check.kind === 'unchecked') {
        flags.couldNotCheck = true
        continue
      }
      if (check.kind === 'ok') {
        modelSpent = subscriptionSpentUntil(check.reading, modelWindow, now) !== undefined
        flags.coolingDown ||= modelSpent
        if (modelSpent && !fallbackOnly(check.reading)) {
          continue
        }
      }
    }
    const candidate = {
      id: account.id,
      label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email
    }
    if (!modelSpent) {
      return { candidate, ...found, ...(rejected.length ? { rejected } : {}) }
    }
    fallback = { ...candidate, modelFallback: true }
  }
  if (fallback) {
    return { candidate: fallback, ...found, ...(rejected.length ? { rejected } : {}) }
  }
  return {
    reason: pickAutomaticSwitchSkipReason(flags),
    ...(rejected.length ? { rejected } : {}),
    ...(flags.couldNotCheck ? { couldNotCheck: true as const } : {})
  }
}

export async function selectNextHostAccount(
  input: Parameters<typeof resolveNextHostAccount>[0]
): Promise<AccountCandidate | undefined> {
  const result = await resolveNextHostAccount(input)
  return 'candidate' in result ? result.candidate : undefined
}
