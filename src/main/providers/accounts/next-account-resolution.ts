import { join } from 'node:path'
import * as order from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { accountsByWeeklyReset } from '#shared/agent-accounts/weekly-reset-account-order'
import {
  defaultProviderAccountOrder,
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '#shared/agent-accounts/provider-account-order'
import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '#shared/agent-accounts/managed-account-types'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import {
  hasNoClaudePlan,
  usageLoginRefusedAt
} from '#shared/agent-usage/rate-limits/usage-sign-out'
import type { AutomaticAccountSwitchCooldownRoom as CooldownRoom } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { memoizeStringResult } from '#shared/collections/string-result-cache'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import {
  DEFAULT_ACCOUNT_COOLDOWN_MS,
  effectiveProviderCooldowns
} from '#shared/settings/account-fallback-cooldowns'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  canonicalPath,
  readRecoveryHistory,
  type RecoveryHistorySubject
} from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { claudeRecoveryLogin, hasCodexSubscription, type LoginCheck } from './next-account-sign-in'
import {
  classifyCooldownSkipRoom,
  logNoAccountOnce,
  type CoolingDownCandidate,
  type SkippedAccountCandidate
} from './next-account-skip-log'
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
    | 'automaticAccountSwitchStrategy'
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

export const isFableModel = order.isFableModel

const chatModel = (e: RecoveryHistorySubject) =>
  (e.record?.options?.model ?? ('model' in e ? e.model : undefined))?.trim()
const recoveryDemand = (p: OrderedAccountProvider, chats: readonly RecoveryHistorySubject[]) =>
  order.combineAccountQuotaDemands(
    p,
    chats.map((e) => order.deriveAccountQuotaDemand({ provider: p, model: chatModel(e) }))
  )
/** The demand treats a chat that reported no model as not using Fable; ranking can't assume that. */
const maySpendFable = (chats: readonly RecoveryHistorySubject[]) =>
  chats.some((e) => !chatModel(e) || isFableModel(chatModel(e)))
type AR = AccountReading
type AA = AccountAuthentication
type MW = 'fableWeekly' | undefined
const evalClaude = (r: AR, auth: AA, w: MW, now: number, staleMs: number) => {
  const d = { provider: 'claude' as const, scope: w ? ('fable' as const) : ('ordinary' as const) }
  return order.evaluatePayerDemand(d, r, now, { auth, staleMs })
}

/** Usage only falls at a reset, so an older reading still vetoes while any spent window's known
 *  reset is ahead, even beside a spent window with no reset, unless the account signed in again. */
export const spentUntilKnownReset = (r: AR, a: AA, w: MW, n: number) =>
  evalClaude(r, a, w, n, 0).knownResetAt

// A confirmed sign-out holds until the account signs in again, an ended plan for a day at most;
// a renewable access token rejects nothing.
export function usageRejectsLogin(
  latest: AccountReading,
  account: AccountAuthentication,
  now: number
): boolean {
  const refusedAt = latest ? usageLoginRefusedAt(latest, now) : undefined
  return refusedAt !== undefined && account.lastAuthenticatedAt <= refusedAt
}

export const classifyAccountUsage = (r: AR, a: AA, w: MW, n: number) =>
  evalClaude(r, a, w, n, STALE_THRESHOLD_MS).status

export type NextHostAccountResolution =
  | {
      candidate: AccountCandidate
      renewed?: string[]
      /** Usage ids to read before trusting this pick, set only when nobody is known to have room. */
      unread?: ReadonlySet<string>
    }
  | {
      reason: AutomaticAccountSwitchSkipReason
      /** Why each later account was passed over, for the log. */
      skipped?: SkippedAccountCandidate[]
      /** Usage ids of the accounts among them without a current reading. */
      unread?: ReadonlySet<string>
      cooldownRoom?: CooldownRoom
    }

/** First later saved signed-in account in order that can open history and is not cooling down;
 *  with 'resets-first', the eligible account whose week resets soonest instead of the next in order.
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
  refused?: (id: string | null, home: string) => boolean
  affectedChats: readonly RecoveryHistorySubject[]
  skipHistoryCheck?: boolean
  /** Set once the caller records `renewed` when it selects; otherwise those accounts stay cooling down. */
  recordsRenewed?: boolean
  now: number
  assertCurrent?: () => void
}): Promise<NextHostAccountResolution> {
  const { provider, settings, observations, cooldowns, launchEnv, activeAccount, now } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(
    defaultProviderAccountOrder(roster),
    settings.providerAccountOrder?.[provider]
  )
  const candidates = order.accountsAfterInOrder(ordered, activeAccount.id)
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
  const demand = recoveryDemand(provider, input.affectedChats)
  const cs = cooldowns && {
    accountCooldowns: { [provider]: cooldowns },
    accountFallbackCooldowns: settings.accountFallbackCooldowns
  }
  const effCd = cs && effectiveProviderCooldowns(cs, provider, observations, now)
  const cooldownIndex = codec.indexProviderCooldowns(provider, effCd)
  const unread = new Set<string>()
  const coolingDown: CoolingDownCandidate[] = []
  const names = settings.managedAccountDisplayNames
  const flags: Record<Exclude<SkippedAccountCandidate['reason'], 'couldNotCheck'>, boolean> &
    Partial<Record<SkippedAccountCandidate['reason'], boolean>> = {
    historyBlocked: false,
    coolingDown: false,
    notSignedIn: false,
    paused: false
  }
  const skipped: SkippedAccountCandidate[] = []
  const skip = (
    account: { id: string },
    reason: SkippedAccountCandidate['reason'],
    checkLogin?: LoginCheck
  ) => {
    skipped.push({ id: account.id, reason, ...(checkLogin && { checkLogin }) })
    flags[reason] = true
  }

  type Login = { home: string; covered: boolean; checkLogin: LoginCheck }
  type Waiting = {
    key: string
    account: (typeof candidates)[number]
    login: Login
    latest: AccountReading
  }
  const resetsFirst = settings.automaticAccountSwitchStrategy === 'resets-first'
  // Ranking needs every account known to have room; saved order takes the first one.
  const withRoom: Waiting[] = []
  // Unknown usage waits until every account known to have room has been tried.
  const unknown: Waiting[] = []
  const admit = async (
    account: (typeof candidates)[number],
    login: Login,
    latest: AccountReading
  ): Promise<NextHostAccountResolution | undefined> => {
    const signedIn = !usageRejectsLogin(latest, account, now) && (await login.checkLogin())
    if (!signedIn) {
      skip(account, signedIn === undefined ? 'couldNotCheck' : 'notSignedIn')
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
    const guesses = input.recordsRenewed ? undefined : settings.accountFallbackCooldowns?.[provider]
    const raw = cooldowns === effCd ? {} : (cooldowns ?? {})
    const renewed = Object.keys(raw).filter((key) => {
      if (raw[key] <= now || effCd?.[key] !== undefined || guesses?.[key] === raw[key]) {
        return false
      }
      const payer = codec.decodeAccountCooldownKey(provider, key)?.payer
      return payer?.kind === 'system' ? login.covered : payer?.id === account.id
    })
    if (renewed.length > 0 && !input.recordsRenewed) {
      return void skip(account, 'coolingDown')
    }
    return {
      ...(renewed.length > 0 && { renewed }),
      candidate: {
        id: account.id,
        label: getManagedAccountDisplayName(names, provider, account.id) ?? account.email
      }
    }
  }

  // With nothing current known, the caller reads these accounts before trusting the pick.
  const readFirst = (
    picked: Extract<NextHostAccountResolution, { candidate: unknown }>,
    latest: AccountReading,
    waiting: readonly Waiting[]
  ): NextHostAccountResolution => {
    if (latest?.status === 'ok' && now - latest.updatedAt <= STALE_THRESHOLD_MS) {
      return picked
    }
    waiting.forEach(({ key }) => unread.add(key))
    return { ...picked, unread }
  }
  // Ranks only accounts that can take over, so one that can't never shifts the order.
  const pickByWeeklyReset = async (
    waiting: readonly Waiting[]
  ): Promise<NextHostAccountResolution | undefined> => {
    const usable: (Waiting & { picked: Parameters<typeof readFirst>[0] })[] = []
    for (const entry of waiting) {
      input.assertCurrent?.()
      const picked = await admit(entry.account, entry.login, entry.latest)
      if (picked && !('candidate' in picked)) {
        return picked
      }
      if (picked) {
        usable.push({ ...entry, picked })
      }
    }
    const countFable = maySpendFable(input.affectedChats)
    const first = accountsByWeeklyReset(usable, ({ latest }) => latest, countFable, now).at(0)
    return first && readFirst(first.picked, first.latest, usable)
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
    const idP = codec.hostCooldownPayer(provider, account.id)
    const payers = login.covered ? [codec.hostCooldownPayer(provider, null, true), idP] : [idP]
    const opts = { payers, cd: cooldownIndex, auth: account, staleMs: STALE_THRESHOLD_MS }
    const { status: usage } = order.evaluatePayerDemand(demand, latest, now, opts)
    const withoutPlan =
      latest !== null && hasNoClaudePlan(latest) && usageRejectsLogin(latest, account, now)
    if (
      usage === 'spent' ||
      withoutPlan ||
      input.refused?.(login.covered ? null : account.id, login.home)
    ) {
      const fallback = settings.accountFallbackCooldowns?.[provider]
      if (
        !latest ||
        now - latest.updatedAt > STALE_THRESHOLD_MS ||
        payers.some((payer) => {
          const marks = payer && cooldownIndex.get(codec.cooldownPayerMapKey(payer))
          return marks?.some(
            ({ key, until }) =>
              until > now &&
              latest.updatedAt <= (fallback?.[key] ?? 0) - DEFAULT_ACCOUNT_COOLDOWN_MS
          )
        })
      ) {
        unread.add(candidateKey)
      }
      const signedOut = !withoutPlan && usageRejectsLogin(latest, account, now)
      skip(account, 'coolingDown', signedOut ? () => Promise.resolve(false) : login.checkLogin)
      coolingDown.push({ payers, reading: usage === 'spent' ? latest : null })
      continue
    }
    if (usage === 'unknown') {
      unknown.push({ key: candidateKey, account, login, latest })
      continue
    }
    if (resetsFirst) {
      withRoom.push({ key: candidateKey, account, login, latest })
      continue
    }
    const picked = await admit(account, login, latest)
    if (picked) {
      return picked
    }
  }
  if (resetsFirst) {
    const picked = (await pickByWeeklyReset(withRoom)) ?? (await pickByWeeklyReset(unknown))
    if (picked) {
      return picked
    }
  }
  for (const [index, { account, login, latest }] of (resetsFirst ? [] : unknown).entries()) {
    input.assertCurrent?.()
    const picked = await admit(account, login, latest)
    if (picked && 'candidate' in picked) {
      return readFirst(picked, latest, unknown.slice(index))
    }
    if (picked) {
      return picked
    }
  }
  const reason = pickAutomaticSwitchSkipReason(flags)
  const cooldownRoom =
    reason === 'all-cooling-down'
      ? classifyCooldownSkipRoom(
          provider,
          demand,
          coolingDown,
          cooldownIndex,
          settings.accountFallbackCooldowns?.[provider],
          now
        )
      : undefined
  const details = skipped.length ? { skipped, ...(unread.size && { unread }) } : {}
  return { reason, ...details, ...(cooldownRoom ? { cooldownRoom } : {}) }
}

/** A reset can't help when every cooling-down account is also signed out. Changes the reason only,
 *  and reads logins until one works, so call it once nothing could be picked. */
export async function recheckCoolingDownLogins(
  next: NextHostAccountResolution
): Promise<NextHostAccountResolution> {
  if (!('reason' in next) || next.reason !== 'all-cooling-down' || !next.skipped) {
    return next
  }
  const skipped: SkippedAccountCandidate[] = []
  for (const entry of next.skipped) {
    if (entry.reason !== 'coolingDown') {
      skipped.push(entry)
    } else if ((await entry.checkLogin?.()) === false) {
      skipped.push({ id: entry.id, reason: 'notSignedIn' })
    } else {
      return next
    }
  }
  const flags = Object.fromEntries(skipped.map(({ reason }) => [reason, true]))
  return { reason: pickAutomaticSwitchSkipReason(flags), skipped }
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
