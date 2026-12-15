import { recoveryModelWindow } from './recovery-model-window'
import { join } from 'node:path'
import {
  accountsFromTopInOrder,
  subscriptionSpentUntil
} from '../../../shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { rateLimitShowsRoom } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { createSwitchRoster } from './automatic-switch-roster'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readRecoveryHistory, type RecoveryHistorySubject } from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { logNoAccountOnce, type SkippedAccountCandidate } from './next-account-skip-log'
import {
  pickAutomaticSwitchSkipReason,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import { spentUntilKnownReset, visitedQuotaAccount } from './automatic-switch-quota'
import type { QuotaLineage } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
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

export type NextHostAccountResolution =
  | { candidate: AccountCandidate }
  | {
      recoveredIds?: ReadonlySet<string | null>
      reason: AutomaticAccountSwitchSkipReason
      /** Why each later account was passed over, for the log. */
      skipped?: SkippedAccountCandidate[]
    }

/** First saved signed-in account in order that can open history and is not cooling down.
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
  quota?: QuotaLineage
  onlyAboveCurrent?: boolean
  roster?: ReturnType<typeof createSwitchRoster>
  blockedFollowTarget?: string
  now: number
  assertCurrent?: () => void
}): Promise<NextHostAccountResolution> {
  const { provider, settings, cooldowns, activeAccount, now } = input
  const { ordered, paused, router, resolveHome, loginFor, reading } =
    input.roster ?? createSwitchRoster(input)
  const candidates = input.onlyAboveCurrent
    ? ordered.slice(
        0,
        Math.max(
          0,
          ordered.findIndex((a) => a.id === activeAccount.id)
        )
      )
    : accountsFromTopInOrder(ordered, activeAccount.id)
  if (!candidates.length) {
    return { reason: 'no-other-account' }
  }

  let history: Awaited<ReturnType<typeof readRecoveryHistory>> | undefined
  let currentHome: string | undefined
  const sourceKey = hostCooldownAccountKey(
    provider,
    activeAccount.id,
    activeAccount.coveredBySystemDefault
  )
  const modelWindow = input.affectedChats.some((entry) =>
    recoveryModelWindow(
      entry.record?.options?.model ?? ('model' in entry ? entry.model : undefined)
    )
  )
    ? 'fableWeekly'
    : undefined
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
    latest: ReturnType<typeof reading>
  }[] = []
  const recoveredIds = new Set<string | null>()
  const signedIn = async (
    account: (typeof candidates)[number],
    login: Login,
    latest: ReturnType<typeof reading>
  ) => {
    // A confirmed sign-out holds until the account signs in again; a renewable access token does not.
    const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
    const authRejected = signedOutAt !== undefined && account.lastAuthenticatedAt <= signedOutAt
    if (authRejected || (await login.checkLogin?.()) !== true) {
      skip(account, 'notSignedIn')
      return false
    }
    return true
  }
  const admit = async (
    account: (typeof candidates)[number],
    login: Login,
    latest: ReturnType<typeof reading>
  ): Promise<NextHostAccountResolution | undefined> => {
    if (!(await signedIn(account, login, latest))) {
      return undefined
    }
    if (input.quota) {
      const previous = await visitedQuotaAccount(
        input.quota,
        login.covered ? null : account.id,
        login.home,
        resolveHome
      )
      if (previous) {
        recoveredIds.add(previous.id)
        return undefined
      }
      if (input.quota.visited.length >= ordered.length) {
        return undefined
      }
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
    const login = await loginFor(account)
    if (!login) {
      skip(account, 'notSignedIn')
      continue
    }
    const candidateKey = hostCooldownAccountKey(provider, account.id, login.covered)
    if (candidateKey === sourceKey) {
      continue
    }
    currentHome ??=
      (await resolveHome(activeAccount.home)) ??
      normalizeRuntimePathForComparison(activeAccount.home)
    if (
      currentHome === normalizeRuntimePathForComparison(login.home) ||
      currentHome === (await resolveHome(login.home))
    ) {
      continue
    }
    const latest = reading(login.covered ? null : account.id)
    if (account.id === input.blockedFollowTarget && !(await signedIn(account, login, latest))) {
      continue
    }
    if ((cooldowns?.[candidateKey] ?? 0) > now) {
      skip(account, 'coolingDown')
      continue
    }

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
    if (!fresh || fresh.status !== 'ok' || !(rateLimitShowsRoom(fresh) || modelRoom)) {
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
    ...(recoveredIds.size ? { recoveredIds } : {}),
    reason:
      (input.quota || input.skipHistoryCheck) && flags.notSignedIn
        ? 'not-signed-in'
        : pickAutomaticSwitchSkipReason(flags),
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
