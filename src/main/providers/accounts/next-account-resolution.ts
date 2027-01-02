import { join } from 'node:path'
import * as order from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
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
import {
  activeCodexAccountLacksModel,
  evaluateCodexAccountModels,
  type CodexModelCache
} from './codex-model-catalog'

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

export const isFableModel = order.isFableModel

const subjectModel = (e: RecoveryHistorySubject) =>
  (e.record?.options?.model ?? ('model' in e ? e.model : undefined))?.trim() || undefined

const recoveryDemand = (p: OrderedAccountProvider, chats: readonly RecoveryHistorySubject[]) =>
  order.combineAccountQuotaDemands(
    p,
    chats.map((e) => order.deriveAccountQuotaDemand({ provider: p, model: subjectModel(e) }))
  )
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

export type NextHostAccountInput = {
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
  /** Shared per-decision cache for Codex models_cache.json reads. */
  codexModelCache?: CodexModelCache
  now: number
  assertCurrent?: () => void
}

type Shared = {
  logins: Map<string, Promise<boolean | undefined>>
  history?: Awaited<ReturnType<typeof readRecoveryHistory>>
}
type Login = { home: string; covered: boolean; checkLogin: LoginCheck }
type Deferred = {
  key: string
  account: ClaudeManagedAccount | CodexManagedAccount
  login: Login
  latest: AccountReading
  room?: boolean
}

function cachedCodexLogin(shared: Shared, acct: CodexManagedAccount, now: number) {
  const hit = shared.logins.get(acct.id)
  if (hit) {
    return hit
  }
  const p = hasCodexSubscription(acct, now)
  shared.logins.set(acct.id, p)
  return p
}

async function pickDeferredCandidate(
  unknown: readonly Deferred[],
  tryLast: readonly Deferred[],
  allowTryLast: boolean,
  unread: Set<string>,
  now: number,
  admitEntry: (entry: Deferred) => Promise<NextHostAccountResolution | undefined>
): Promise<NextHostAccountResolution | undefined> {
  const list = allowTryLast
    ? [...unknown, ...tryLast.filter((d) => d.room), ...tryLast.filter((d) => !d.room)]
    : unknown
  const fresh = (r: AccountReading) => r?.status === 'ok' && now - r.updatedAt <= STALE_THRESHOLD_MS
  for (const [index, entry] of list.entries()) {
    const picked = await admitEntry(entry)
    if (picked && 'candidate' in picked) {
      if (fresh(entry.latest)) {
        return index >= unknown.length && unread.size ? { ...picked, unread } : picked
      }
      list.slice(index).forEach((d) => !fresh(d.latest) && unread.add(d.key))
      return { ...picked, unread }
    }
    if (picked) {
      return picked
    }
  }
  return undefined
}

async function resolveWithModelPasses(
  input: NextHostAccountInput,
  runPass: typeof resolveNextHostAccount
): Promise<NextHostAccountResolution> {
  const all =
    input.provider === 'codex'
      ? [...new Set(input.affectedChats.map(subjectModel).filter((m): m is string => Boolean(m)))]
      : []
  const trig = all.length ? subjectModel(input.affectedChats[0]!) : undefined
  const shared: Shared = { logins: new Map() }
  if (all.length <= 1 && (!all.length || Boolean(trig))) {
    return runPass(input, { models: all, allowTryLast: true, shared })
  }
  const base = { ...input, codexModelCache: input.codexModelCache ?? new Map() }
  const first = await runPass(base, { models: all, allowTryLast: false, shared })
  return 'candidate' in first || first.reason === 'history-cannot-move'
    ? first
    : runPass(base, { models: trig ? [trig] : [], allowTryLast: true, shared })
}

/** First later saved signed-in account in order that can open history and is not cooling down.
 *  Accounts whose fresh reading shows room go first; unknown ones only when none has room. A spent
 *  window vetoes while fresh, or at any age until its known reset. A signed-out one vetoes until
 *  the account signs in again. */
export async function resolveNextHostAccount(
  input: NextHostAccountInput,
  passState?: { models: readonly string[]; allowTryLast: boolean; shared: Shared }
): Promise<NextHostAccountResolution> {
  if (!passState) {
    return resolveWithModelPasses(input, resolveNextHostAccount)
  }
  const { models: codexModels, allowTryLast, shared } = passState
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
  const flags: Record<Exclude<SkippedAccountCandidate['reason'], 'couldNotCheck'>, boolean> &
    Partial<Record<SkippedAccountCandidate['reason'], boolean>> = {
    historyBlocked: false,
    missingModel: false,
    coolingDown: false,
    notSignedIn: false,
    paused: false
  }
  const codexCtx = codexModels.length
    ? {
        currentHome: activeAccount.home,
        accounts: settings.codexManagedAccounts ?? [],
        models: codexModels,
        now,
        cache: input.codexModelCache ?? new Map()
      }
    : undefined
  const skipped: SkippedAccountCandidate[] = []
  const skip = (
    account: { id: string },
    reason: SkippedAccountCandidate['reason'],
    checkLogin?: LoginCheck
  ) => {
    skipped.push({ id: account.id, reason, ...(checkLogin && { checkLogin }) })
    flags[reason] = true
  }

  const names = settings.managedAccountDisplayNames
  const unknown: Deferred[] = []
  const tryLast: Deferred[] = []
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
      shared.history ??= await readRecoveryHistory(
        provider,
        input.affectedChats,
        input.assertCurrent
      )
      if (shared.history === 'blocked') {
        return { reason: 'history-cannot-move' }
      }
      const canOpen =
        shared.history === 'reachable' ||
        (typeof shared.history === 'object' &&
          shared.history.projects === (await resolveHome(join(login.home, 'projects'))))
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
            checkLogin: () => cachedCodexLogin(shared, account, now),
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
    if (codexCtx) {
      const cov = await evaluateCodexAccountModels(
        login.home,
        account.lastAuthenticatedAt,
        codexCtx
      )
      if (cov === 'skip') {
        skip(account, 'missingModel')
        continue
      }
      if (cov === 'tryLast') {
        tryLast.push({ key: candidateKey, account, login, latest, room: usage === 'room' })
        continue
      }
    }
    if (usage === 'unknown') {
      unknown.push({ key: candidateKey, account, login, latest })
      continue
    }
    const picked = await admit(account, login, latest)
    if (picked) {
      return picked
    }
  }
  const deferredPick = await pickDeferredCandidate(
    unknown,
    tryLast,
    allowTryLast,
    unread,
    now,
    ({ account, login, latest }) => {
      input.assertCurrent?.()
      return admit(account, login, latest)
    }
  )
  if (deferredPick) {
    return deferredPick
  }
  if (
    !flags.missingModel &&
    (await activeCodexAccountLacksModel(input, demand, cooldownIndex, codexCtx))
  ) {
    flags.missingModel = true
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
