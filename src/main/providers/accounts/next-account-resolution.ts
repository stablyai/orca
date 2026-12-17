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
import { rateLimitShowsRoom } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { RateLimitWindow } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { accountCooldownStands } from '../../../shared/settings/account-fallback-cooldowns'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  canonicalPath,
  readRecoveryHistory,
  type RecoveryHistorySubject
} from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'
import { logNoAccountOnce, type SkippedAccountCandidate } from './next-account-skip-log'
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
    | 'accountFallbackCooldowns'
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

export function latestAccountReading(
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null
) {
  return (
    (observations &&
      getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })) ??
    null
  )
}

type AccountReading = ReturnType<typeof latestAccountReading>
type AccountAuthentication = { lastAuthenticatedAt: number }

export const isFableModel = (model: string | undefined): boolean =>
  /^(?:claude-)?fable(?:-|$)/i.test(model ?? '')

const recoveryModelWindow = (chats: readonly RecoveryHistorySubject[]) =>
  chats.some((entry) =>
    isFableModel(entry.record?.options?.model ?? ('model' in entry ? entry.model : undefined))
  )
    ? 'fableWeekly'
    : undefined

/** Usage only falls at a reset, so an older reading still vetoes while any spent window's known
 *  reset is ahead, even beside a spent window with no reset, unless the account signed in again. */
export function spentUntilKnownReset(
  latest: AccountReading,
  account: AccountAuthentication,
  modelWindow: 'fableWeekly' | undefined,
  now: number
): number | undefined {
  if (!latest || latest.status !== 'ok' || latest.updatedAt < account.lastAuthenticatedAt) {
    return undefined
  }
  const resetAt = Math.max(
    knownSpentReset(latest.session),
    knownSpentReset(latest.weekly),
    knownSpentReset(latest.monthly),
    knownSpentReset(modelWindow && latest[modelWindow])
  )
  return resetAt > now ? resetAt : undefined
}

function knownSpentReset(window: RateLimitWindow | null | undefined): number {
  return window &&
    window.usedPercent >= 100 &&
    typeof window.resetsAt === 'number' &&
    Number.isFinite(window.resetsAt)
    ? window.resetsAt
    : Number.NEGATIVE_INFINITY
}

// A confirmed sign-out holds until the account signs in again; a renewable access token does not.
export function usageRejectsLogin(latest: AccountReading, account: AccountAuthentication): boolean {
  const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
  return signedOutAt !== undefined && account.lastAuthenticatedAt <= signedOutAt
}

export function classifyAccountUsage(
  latest: AccountReading,
  account: AccountAuthentication,
  modelWindow: 'fableWeekly' | undefined,
  now: number
): 'spent' | 'unknown' | 'room' {
  const fresh = latest && now - latest.updatedAt <= STALE_THRESHOLD_MS ? latest : null
  const spentUntil = fresh
    ? subscriptionSpentUntil(fresh, modelWindow, now)
    : spentUntilKnownReset(latest, account, modelWindow, now)
  if (spentUntil !== undefined) {
    return 'spent'
  }
  // A model chat's own window with room counts too.
  const modelRoom = modelWindow !== undefined && (fresh?.[modelWindow]?.usedPercent ?? 100) < 100
  return fresh?.status === 'ok' && (rateLimitShowsRoom(fresh) || modelRoom) ? 'room' : 'unknown'
}

export type NextHostAccountResolution =
  | { candidate: AccountCandidate }
  | {
      reason: AutomaticAccountSwitchSkipReason
      /** Why each later account was passed over, for the log. */
      skipped?: SkippedAccountCandidate[]
    }

/** First later saved signed-in account in order that can open history and is not cooling down.
 *  Accounts whose fresh reading shows room go first; unknown ones only when none has room. A spent
 *  window vetoes while fresh, or at any age until its known reset. A signed-out one vetoes until
 *  the account signs in again. */
export async function resolveNextHostAccount(input: {
  provider: OrderedAccountProvider
  settings: AccountCandidateSettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  cooldowns: Readonly<Record<string, number>> | undefined
  launchEnv: NodeJS.ProcessEnv
  activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
  affectedChats: readonly RecoveryHistorySubject[]
  skipHistoryCheck?: boolean
  now: number
  assertCurrent?: () => void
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
  const modelWindow = recoveryModelWindow(input.affectedChats)
  const names = settings.managedAccountDisplayNames
  const flags = {
    historyBlocked: false,
    coolingDown: false,
    notSignedIn: false,
    paused: false
  }
  const skipped: SkippedAccountCandidate[] = []
  const skip = (account: { id: string }, reason: SkippedAccountCandidate['reason']) => {
    skipped.push({ id: account.id, reason })
    flags[reason] = true
  }

  type Login = { home: string; covered: boolean; checkLogin?: () => Promise<boolean> }
  // Unknown usage waits until every account known to have room has been tried.
  const unknown: {
    account: (typeof candidates)[number]
    login: Login
    latest: AccountReading
  }[] = []
  const admit = async (
    account: (typeof candidates)[number],
    login: Login,
    latest: AccountReading
  ): Promise<NextHostAccountResolution | undefined> => {
    if (usageRejectsLogin(latest, account) || (await login.checkLogin?.()) !== true) {
      skip(account, 'notSignedIn')
      return undefined
    }
    if (!input.skipHistoryCheck) {
      history ??= await readRecoveryHistory(provider, input.affectedChats, input.assertCurrent)
      if (history === 'blocked') {
        return { reason: 'history-cannot-move' }
      }
      const canOpen =
        history === 'reachable' ||
        (typeof history === 'object' &&
          history.projects === (await resolveHome(join(login.home, 'projects'))))
      if (!canOpen) {
        skip(account, 'historyBlocked')
        return undefined
      }
    }
    return {
      candidate: {
        id: account.id,
        label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email
      }
    }
  }

  for (const account of candidates) {
    input.assertCurrent?.()
    const block = switchDestinationBlock(account, paused)
    if (block === 'other-runtime' || (provider === 'claude' && router === undefined)) {
      continue
    }
    if (block === 'paused') {
      skip(account, 'paused')
      continue
    }
    if (account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt) {
      skip(account, 'notSignedIn')
      continue
    }
    const login =
      'managedHomePath' in account
        ? {
            home: account.managedHomePath,
            checkLogin: () => hasCodexSubscription(account, now),
            covered: false
          }
        : await readClaudeLogin?.(account)
    if (!login) {
      skip(account, 'notSignedIn')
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
    if (
      accountCooldownStands(
        cooldowns?.[candidateKey],
        settings.accountFallbackCooldowns?.[provider]?.[candidateKey],
        latest,
        now
      )
    ) {
      skip(account, 'coolingDown')
      continue
    }
    const usage = classifyAccountUsage(latest, account, modelWindow, now)
    if (usage === 'spent') {
      skip(account, 'coolingDown')
      continue
    }
    if (usage === 'unknown') {
      unknown.push({ account, login, latest })
      continue
    }
    const picked = await admit(account, login, latest)
    if (picked) {
      return picked
    }
  }
  for (const { account, login, latest } of unknown) {
    input.assertCurrent?.()
    const picked = await admit(account, login, latest)
    if (picked) {
      return picked
    }
  }
  return {
    reason: pickAutomaticSwitchSkipReason(flags),
    ...(skipped.length ? { skipped } : {})
  }
}

/** `resolveNextHostAccount`, logging why no account could take over. */
export const resolveNextHostAccountLogged: typeof resolveNextHostAccount = async (input) =>
  logNoAccountOnce(input.provider, await resolveNextHostAccount(input))

export async function selectNextHostAccount(
  input: Parameters<typeof resolveNextHostAccount>[0]
): Promise<AccountCandidate | undefined> {
  const result = await resolveNextHostAccount(input)
  return 'candidate' in result ? result.candidate : undefined
}
