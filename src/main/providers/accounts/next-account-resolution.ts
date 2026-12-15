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
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  canonicalPath,
  hasClaudeNonSubscriptionSettingsEnv,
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

const recoveryModelWindow = (chats: readonly RecoveryHistorySubject[]) =>
  chats.some((entry) =>
    /^(?:claude-)?fable(?:-|$)/i.test(
      entry.record?.options?.model ?? ('model' in entry ? (entry.model ?? '') : '')
    )
  )
    ? 'fableWeekly'
    : undefined

/** Usage only falls at a reset, so an older reading still vetoes while any spent window's known
 *  reset is ahead, even beside a spent window with no reset, unless the account signed in again. */
function spentUntilKnownReset(
  latest: ReturnType<typeof latestAccountReading>,
  account: { lastAuthenticatedAt: number },
  modelWindow: 'fableWeekly' | undefined,
  now: number
): boolean {
  if (!latest || latest.status !== 'ok' || latest.updatedAt < account.lastAuthenticatedAt) {
    return false
  }
  return [latest.session, latest.weekly, latest.monthly, modelWindow && latest[modelWindow]].some(
    (window) =>
      window != null &&
      window.usedPercent >= 100 &&
      typeof window.resetsAt === 'number' &&
      Number.isFinite(window.resetsAt) &&
      window.resetsAt > now
  )
}

export type NextHostAccountResolution =
  | { candidate: AccountCandidate; home?: string }
  | {
      reason: AutomaticAccountSwitchSkipReason
      /** Why each later account was passed over, for the log. */
      skipped?: SkippedAccountCandidate[]
    }

/** First later saved signed-in account in order that can open history and is not cooling down.
 *  Recovery prefers fresh readings with room. New chats rotate in saved order. A spent
 *  window vetoes while fresh, or at any age until its known reset. A signed-out one vetoes until
 *  the account signs in again. */
export async function resolveNextHostAccount(
  input: {
    provider: OrderedAccountProvider
    settings: AccountCandidateSettings
    observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
    cooldowns: Readonly<Record<string, number>> | undefined
    launchEnv: NodeJS.ProcessEnv
    affectedChats: readonly RecoveryHistorySubject[]
    now: number
    assertCurrent?: () => void
  } & (
    | {
        activeAccount: {
          id: string | null
          home: string
          coveredBySystemDefault?: boolean
          pinned?: boolean
        }
        roundRobin?: never
      }
    | {
        roundRobin: { ids: readonly string[]; after?: string; model?: string }
        activeAccount?: never
      }
  )
): Promise<NextHostAccountResolution> {
  const { provider, settings, observations, cooldowns, launchEnv, activeAccount, now } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(roster, settings.providerAccountOrder?.[provider])
  const rotation = input.roundRobin
  const candidates = accountsAfterInOrder(ordered, rotation ? rotation.after : activeAccount?.id)
  const previous = rotation && ordered.find((account) => account.id === rotation.after)
  if (previous) {
    candidates.push(previous)
  }
  if (!candidates.length) {
    return { reason: 'no-other-account' }
  }
  const paused = readPausedAccountIds(settings, provider)
  let history: Awaited<ReturnType<typeof readRecoveryHistory>> | undefined
  let currentHome: string | undefined
  const sourceKey =
    activeAccount &&
    hostCooldownAccountKey(provider, activeAccount.id, activeAccount.coveredBySystemDefault)
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  const resolveHome = memoizeStringResult(canonicalPath, 2 * roster.length)
  const modelWindow =
    rotation && /^(?:claude-)?fable(?:-|$)/i.test(rotation.model ?? '')
      ? 'fableWeekly'
      : recoveryModelWindow(input.affectedChats)
  const names = settings.managedAccountDisplayNames
  const flags = { historyBlocked: false, coolingDown: false, notSignedIn: false, paused: false }
  const skipped: SkippedAccountCandidate[] = []
  const skip = (account: { id: string }, reason: SkippedAccountCandidate['reason']) => {
    skipped.push({ id: account.id, reason })
    flags[reason] = true
  }

  type Login = { home: string; covered: boolean; checkLogin?: () => Promise<boolean> }
  const admit = async (
    account: (typeof candidates)[number],
    login: Login,
    latest: ReturnType<typeof latestAccountReading>
  ): Promise<NextHostAccountResolution | undefined> => {
    // A confirmed sign-out holds until the account signs in again; a renewable access token does not.
    const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
    const authRejected = signedOutAt !== undefined && account.lastAuthenticatedAt <= signedOutAt
    if (authRejected || (await login.checkLogin?.()) !== true) {
      skip(account, 'notSignedIn')
      return undefined
    }
    const pinnedClaude = provider === 'claude' && (rotation || activeAccount?.pinned)
    if (pinnedClaude && (await hasClaudeNonSubscriptionSettingsEnv(login.home))) {
      skip(account, 'couldNotCheck')
      return undefined
    }
    if (rotation) {
      return { candidate: { id: account.id, label: account.email }, home: login.home }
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
      skip(account, 'historyBlocked')
      return undefined
    }
    return {
      ...(activeAccount?.pinned ? { home: login.home } : {}),
      candidate: {
        id: account.id,
        label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email
      }
    }
  }

  const unknown: Parameters<typeof admit>[] = []
  for (const account of candidates) {
    input.assertCurrent?.()
    if (rotation && !rotation.ids.includes(account.id)) {
      continue
    }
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
            checkLogin: () => hasCodexSubscription(account),
            covered: false
          }
        : await readClaudeLogin?.(account)
    if (!login) {
      skip(account, 'notSignedIn')
      continue
    }
    const candidateKey = hostCooldownAccountKey(provider, account.id, login.covered)
    if (login.covered && (!activeAccount || activeAccount.pinned)) {
      skip(account, 'notSignedIn')
      continue
    }
    if (activeAccount) {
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
    }
    if ((cooldowns?.[candidateKey] ?? 0) > now) {
      skip(account, 'coolingDown')
      continue
    }
    const latest = latestAccountReading(observations, login.covered ? null : account.id)
    const fresh = latest && now - latest.updatedAt <= STALE_THRESHOLD_MS ? latest : null
    if (
      fresh
        ? subscriptionSpentUntil(fresh, modelWindow, now) !== undefined
        : spentUntilKnownReset(latest, account, modelWindow, now)
    ) {
      skip(account, 'coolingDown')
      continue
    }
    // A model chat's own window with room counts too; a spent one was vetoed above.
    const modelRoom = modelWindow !== undefined && (fresh?.[modelWindow]?.usedPercent ?? 100) < 100
    if (
      !rotation &&
      (!fresh || fresh.status !== 'ok' || !(rateLimitShowsRoom(fresh) || modelRoom))
    ) {
      unknown.push([account, login, latest])
      continue
    }
    const picked = await admit(account, login, latest)
    if (picked) {
      return picked
    }
  }
  for (const args of unknown) {
    input.assertCurrent?.()
    const picked = await admit(...args)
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
