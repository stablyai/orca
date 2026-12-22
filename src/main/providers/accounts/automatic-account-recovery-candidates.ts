import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import {
  accountShowsRecovery,
  higherAccounts,
  managedAccountReadingWithSlot,
  type ManagedAccount,
  type ManagedAccountReading,
  type RecoveryProvider
} from './automatic-account-recovery-rules'
import type {
  AutomaticAccountRecoveryRunOptions,
  AutomaticAccountRecoveryDeps,
  RecoveryRateLimits
} from './automatic-account-recovery-types'
import { latestAccountReading, resolveNextHostAccount } from './next-account-resolution'
import { guardRecoveryObservations } from './automatic-account-recovery-readings'

type HigherReadingEntry = { account: ManagedAccount; info: ManagedAccountReading }
type Observations = ReturnType<RecoveryRateLimits['cachedAccountUsage']>
type HigherState = NonNullable<ReturnType<typeof higherAccounts>>

async function readHigherReadings(
  provider: RecoveryProvider,
  accounts: readonly ManagedAccount[],
  observations: Observations | undefined,
  launchEnv: NodeJS.ProcessEnv
): Promise<{ found: HigherReadingEntry[]; missing: ManagedAccount[] }> {
  const found: HigherReadingEntry[] = []
  const missing: ManagedAccount[] = []
  const results = await Promise.all(
    accounts.map(async (account) => ({
      account,
      info: await managedAccountReadingWithSlot(provider, account, observations, launchEnv)
    }))
  )
  for (const result of results) {
    if (result.info) {
      found.push({ account: result.account, info: result.info })
    } else {
      missing.push(result.account)
    }
  }
  return { found, missing }
}

function readingIsUsable(reading: ProviderRateLimits | null, now: number): boolean {
  return (
    reading !== null &&
    reading.status === 'ok' &&
    reading.error === null &&
    now - reading.updatedAt <= STALE_THRESHOLD_MS
  )
}

export async function refreshInactiveAccounts(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider,
  options: { force?: boolean } = {}
): Promise<boolean> {
  const settings = deps.settings()
  const now = (deps.now ?? Date.now)()
  const state = higherAccounts(provider, settings, now)
  if (!state) {
    return true
  }
  const rateLimits = deps.rateLimits()
  if (!rateLimits) {
    return false
  }
  const observations = guardRecoveryObservations(
    provider,
    rateLimits.cachedAccountUsage(provider, true),
    deps.readingGuard
  )
  const launchEnv = deps.launchEnv(provider, settings)
  const before = await readHigherReadings(provider, state.higher, observations, launchEnv)
  const systemBefore = state.systemDefault ? latestAccountReading(observations, null) : null
  const needsRefresh =
    before.missing.length > 0 ||
    before.found.some((entry) => !readingIsUsable(entry.info.reading, now)) ||
    (state.systemDefault && !readingIsUsable(systemBefore, now))
  if (!needsRefresh) {
    return true
  }
  const canFetch =
    provider === 'codex'
      ? typeof rateLimits.fetchInactiveCodexAccountsOnOpen === 'function'
      : typeof rateLimits.fetchInactiveClaudeAccountsOnOpen === 'function'
  if (!canFetch) {
    return false
  }
  try {
    const force = options.force === true
    await (provider === 'codex'
      ? rateLimits.fetchInactiveCodexAccountsOnOpen?.(force)
      : rateLimits.fetchInactiveClaudeAccountsOnOpen?.(false, force))
  } catch {
    return false
  }
  const afterNow = (deps.now ?? Date.now)()
  const afterObservations = guardRecoveryObservations(
    provider,
    deps.rateLimits()?.cachedAccountUsage(provider, true),
    deps.readingGuard
  )
  const after = await readHigherReadings(provider, state.higher, afterObservations, launchEnv)
  if (
    after.missing.length > 0 ||
    after.found.some((entry) => !readingIsUsable(entry.info.reading, afterNow))
  ) {
    return false
  }
  if (
    state.systemDefault &&
    !readingIsUsable(latestAccountReading(afterObservations, null), afterNow)
  ) {
    return false
  }
  return true
}

export function requestBackgroundRefresh(
  deps: AutomaticAccountRecoveryDeps,
  provider: RecoveryProvider,
  run: AutomaticAccountRecoveryRunOptions
): void {
  void refreshInactiveAccounts(deps, provider, { force: run.forceRefresh === true })
    .then((ok) => {
      if (!ok) {
        run.noteRefreshFailure?.()
      }
    })
    .catch(() => run.noteRefreshFailure?.())
}

function filteredRecoverySettings(
  provider: RecoveryProvider,
  settings: AccountSwitchSettings,
  state: HigherState,
  recoveredIds: ReadonlySet<string>
): AccountSwitchSettings | null {
  const roster = MANAGED_ACCOUNT_LANES[provider].accounts(settings) ?? []
  const keepIds = new Set([state.currentId, ...recoveredIds])
  const filteredRoster = roster.filter((account) => keepIds.has(account.id))
  if (
    state.currentId !== null &&
    !filteredRoster.some((account) => account.id === state.currentId)
  ) {
    return null
  }
  const filteredOrder = settings.providerAccountOrder?.[provider]?.filter((id) => keepIds.has(id))
  return {
    ...settings,
    ...(provider === 'codex'
      ? { codexManagedAccounts: filteredRoster as CodexManagedAccount[] }
      : { claudeManagedAccounts: filteredRoster as ClaudeManagedAccount[] }),
    ...(settings.providerAccountOrder
      ? {
          providerAccountOrder: {
            ...settings.providerAccountOrder,
            [provider]: filteredOrder ?? []
          }
        }
      : {})
  }
}

export async function resolveRecoverableHigherTarget(args: {
  deps: AutomaticAccountRecoveryDeps
  provider: RecoveryProvider
  state: HigherState
  settings: AccountSwitchSettings
  launchEnv: NodeJS.ProcessEnv
  home: string
  observations: Observations
  now: number
  run: AutomaticAccountRecoveryRunOptions
}): Promise<{ targetId: string; readingAccountId: string | null; covered: boolean } | null> {
  const { deps, provider, state, settings, launchEnv, home, observations, now, run } = args
  const isCancelled = run.isCancelled
  if (isCancelled?.()) {
    return null
  }
  const { found, missing } = await readHigherReadings(
    provider,
    state.higher,
    observations,
    launchEnv
  )
  if (isCancelled?.()) {
    return null
  }
  const recovered = found.filter((entry) =>
    accountShowsRecovery(
      provider,
      entry.account.id,
      settings,
      entry.info.reading,
      now,
      entry.info.covered
    )
  )
  const needsRefresh =
    missing.length > 0 || found.some((entry) => !readingIsUsable(entry.info.reading, now))
  if (needsRefresh) {
    requestBackgroundRefresh(deps, provider, run)
  }
  if (recovered.length === 0) {
    return null
  }
  const cancelled = new Error('Automatic account recovery cancelled')
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  for (const chosen of recovered) {
    if (isCancelled?.()) {
      return null
    }
    const filteredSettings = filteredRecoverySettings(
      provider,
      settings,
      state,
      new Set([chosen.account.id])
    )
    if (!filteredSettings) {
      continue
    }
    const resolution = await boundedSwitchAwait(
      resolveNextHostAccount({
        provider,
        settings: filteredSettings,
        observations,
        cooldowns: settings.accountCooldowns?.[provider],
        launchEnv,
        activeAccount: { id: state.currentId, home },
        affectedChats: [],
        skipHistoryCheck: true,
        allowOverage: true,
        now,
        ...(isCancelled
          ? {
              assertCurrent: () => {
                if (isCancelled()) {
                  throw cancelled
                }
              }
            }
          : {})
      }),
      deadlineAt,
      deps.now ?? Date.now
    ).catch((error: unknown) => {
      if (error === SWITCH_BOUNDED_TIMEOUT || error === cancelled) {
        return null
      }
      throw error
    })
    if (isCancelled?.()) {
      return null
    }
    if (resolution === null) {
      return null
    }
    if (!resolution || !('candidate' in resolution)) {
      continue
    }
    if (resolution.candidate.id !== chosen.account.id) {
      continue
    }
    return {
      targetId: chosen.account.id,
      readingAccountId: chosen.info.readingAccountId,
      covered: chosen.info.covered
    }
  }
  return null
}
