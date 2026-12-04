import { join } from 'node:path'
import {
  laterAccountReset,
  nextAccountInOrder,
  subscriptionSpentUntil,
  type AccountOrderAdvance,
  type AccountRecoveryCandidate,
  type HostNextAccount,
  type ChatAccountRecovery
} from '../../../shared/agent-accounts/next-account-in-order'
import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { memoizeStringResult } from '../../../shared/collections/string-result-cache'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { canonicalPath, readRecoveryHistory } from './account-recovery-history'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'

import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'

export type AccountRecoveryRead = {
  record: AgentSessionRecord
  cut: { resetsAt?: number; fence?: number }
  transcriptPath?: string
  launchEnv: NodeJS.ProcessEnv
  signal?: AbortSignal
}

type RecoverySettings = Partial<
  Pick<
    GlobalSettings,
    | 'experimentalAccountSwitching'
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'providerAccountOrder'
    | 'managedAccountDisplayNames'
  >
>
type RecoveryDeps = {
  settings: () => RecoverySettings
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  now: number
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

const recoveryModelWindow = (chats: readonly Pick<AccountRecoveryRead, 'record'>[]) =>
  chats.some(({ record }) => /^(?:claude-)?fable(?:-|$)/i.test(record.options?.model ?? ''))
    ? 'fableWeekly'
    : undefined

async function readAccountCandidates(input: {
  provider: OrderedAccountProvider
  launchEnv: NodeJS.ProcessEnv
  settings: RecoverySettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
  currentHome: string | null
  currentId?: string | null
  chats: readonly Pick<AccountRecoveryRead, 'record' | 'transcriptPath'>[]
  modelWindow: ReturnType<typeof recoveryModelWindow>
  holds?: ReadonlyMap<string | null, number | null>
  assertCurrent?: () => void
  signal?: AbortSignal
}) {
  const {
    provider,
    launchEnv,
    settings,
    observations,
    now,
    currentHome,
    currentId,
    assertCurrent
  } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  let validUntil = now + STALE_THRESHOLD_MS
  const read = (id: string | null) => {
    const observation = freshAccountReading(observations, id, now)
    validUntil = Math.min(validUntil, (observation?.updatedAt ?? now) + STALE_THRESHOLD_MS)
    return observation
  }
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  const resolveHome = memoizeStringResult(canonicalPath, 2 * roster.length)
  const history = roster.length
    ? await readRecoveryHistory(provider, input.chats, assertCurrent)
    : 'reachable'
  const accounts: AccountRecoveryCandidate[] = []
  const names = settings.managedAccountDisplayNames
  let current: Pick<AccountRecoveryCandidate, 'id' | 'label' | 'spentUntil'> | undefined
  for (const account of normalizeProviderAccountOrder(
    roster,
    settings.providerAccountOrder?.[provider]
  )) {
    input.signal?.throwIfAborted()
    assertCurrent?.()
    const runtime =
      'managedAuthPath' in account ? account.managedAuthRuntime : account.managedHomeRuntime
    const label = getManagedAccountDisplayName(names, provider, account.id) ?? account.email
    const canReadLogin =
      runtime !== 'wsl' &&
      (provider !== 'claude' || router !== undefined) &&
      !('managedHomePath' in account && parseWslUncPath(account.managedHomePath))
    const claudeLogin =
      canReadLogin && 'managedAuthPath' in account ? await readClaudeLogin?.(account) : undefined
    if (account.id === currentId) {
      const reading = read(claudeLogin?.covered ? null : currentId)
      current = {
        id: currentId,
        label,
        spentUntil: subscriptionSpentUntil(reading, input.modelWindow, now)
      }
      continue
    }
    if (!canReadLogin) {
      // Never probe a different runtime's home from the execution host.
      accounts.push({ id: account.id, label, signedIn: true, canOpen: false })
      continue
    }
    const login =
      'managedHomePath' in account
        ? {
            home: account.managedHomePath,
            checkLogin: () => hasCodexSubscription(account),
            covered: false
          }
        : claudeLogin
    if (!login) {
      continue
    }
    const { home, checkLogin, covered } = login
    const quotaId = covered ? null : undefined
    const reading = read(covered ? null : account.id)
    const spentUntil = subscriptionSpentUntil(reading, input.modelWindow, now)
    if (
      currentHome !== null &&
      (currentHome === normalizeRuntimePathForComparison(home) ||
        currentHome === (await resolveHome(home)))
    ) {
      current ??= { id: account.id, label, spentUntil }
      continue
    }
    const included = reading?.session ?? reading?.weekly ?? reading?.monthly
    const paid = reading?.extraUsage?.enabled
    const needsReading = [
      reading?.session,
      reading?.weekly,
      reading?.monthly,
      input.modelWindow ? reading?.[input.modelWindow] : null
    ].some(
      (window) =>
        window && window.usedPercent >= 100 && window.resetsAt !== null && window.resetsAt <= now
    )
    if (assertCurrent && (reading?.status !== 'ok' || paid || !included || needsReading)) {
      continue
    }
    const failure = reading?.usageMetadata?.failureKind
    const needsSignIn = failure === 'missing-credentials' || failure === 'stale-token'
    const signedIn = !needsSignIn && (await checkLogin?.()) === true
    const canOpen =
      signedIn &&
      (history === 'reachable' ||
        (typeof history === 'object' &&
          history.projects === (await resolveHome(join(home, 'projects')))))
    accounts.push({ id: account.id, label, signedIn, canOpen, spentUntil, quotaId })
    const held = input.holds?.has(covered ? null : account.id)
    if (signedIn && (history === 'blocked' || (canOpen && spentUntil === undefined && !held))) {
      break
    }
  }
  return { accounts, current, validUntil }
}

export async function resolveNextAccount(
  input: AccountRecoveryRead,
  deps: RecoveryDeps
): Promise<ChatAccountRecovery | undefined> {
  const { record, cut, launchEnv } = input
  const provider = record.provider
  const settings = deps.settings()
  if (
    settings.experimentalAccountSwitching !== true ||
    (provider !== 'claude' && provider !== 'codex')
  ) {
    return undefined
  }
  const hit = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  if (hit.relaunched) {
    return undefined
  }
  if (record.location.wslDistro !== null) {
    return { kind: 'blocked', validUntil: deps.now + STALE_THRESHOLD_MS }
  }
  const home = agentSessionAccountHomePath(hit.home ?? record.accountHome)
  const { accounts, current, validUntil } = await readAccountCandidates({
    provider,
    settings,
    launchEnv,
    now: deps.now,
    observations: deps.rateLimits?.cachedAccountUsage(provider),
    currentHome: home
      ? ((await canonicalPath(home)) ?? normalizeRuntimePathForComparison(home))
      : null,
    currentId: hit.accountId,
    chats: [input],
    modelWindow: recoveryModelWindow([input]),
    signal: input.signal
  })
  const cutReset = cut.resetsAt !== undefined && cut.resetsAt > deps.now ? cut.resetsAt : undefined
  const spentUntil =
    laterAccountReset(cutReset, current?.spentUntil) ??
    (cut.resetsAt === undefined || current?.spentUntil === null ? null : undefined)
  if (deps.settings() !== settings) {
    return undefined
  }
  const id = hit.accountId ?? current?.id
  const choice = nextAccountInOrder({
    accounts,
    current: { id, label: current?.label, spentUntil }
  })
  return { ...choice, validUntil }
}

export async function resolveNextAccountForHost(
  input: {
    provider: OrderedAccountProvider
    launchEnv: NodeJS.ProcessEnv
    activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
    affectedChats: readonly Pick<AccountRecoveryRead, 'record' | 'transcriptPath'>[]
    advances: readonly AccountOrderAdvance[]
    assertCurrent?: () => void
  },
  deps: RecoveryDeps
): Promise<(HostNextAccount & { destinationQuotaId?: string | null }) | undefined> {
  const { provider, launchEnv, affectedChats, advances, activeAccount } = input
  const settings = deps.settings()
  if (settings.experimentalAccountSwitching !== true) {
    return undefined
  }
  const { id, home } = activeAccount
  const usageId = activeAccount.coveredBySystemDefault ? null : id
  const observations = deps.rateLimits?.cachedAccountUsage(provider, true)
  const reading = freshAccountReading(observations, usageId, deps.now)
  const modelWindow = recoveryModelWindow(affectedChats)
  const spentUntil = subscriptionSpentUntil(reading, modelWindow, deps.now)
  if (spentUntil === undefined) {
    return { kind: 'not-exhausted' }
  }
  const holds = new Map(
    advances
      .filter((advance) => advance.spentUntil === null || advance.spentUntil > deps.now)
      .map((advance) => [advance.accountId, advance.spentUntil])
  )
  if (holds.has(usageId)) {
    return { kind: 'already-advanced' }
  }
  const { accounts, current } = await readAccountCandidates({
    provider,
    settings,
    launchEnv,
    observations,
    now: deps.now,
    currentHome: await canonicalPath(home),
    currentId: id,
    chats: affectedChats,
    modelWindow,
    holds,
    assertCurrent: input.assertCurrent
  })
  const latest = deps.rateLimits?.cachedAccountUsage(provider, true)
  if (deps.settings() !== settings || freshAccountReading(latest, usageId, deps.now) !== reading) {
    return undefined
  }
  const exhausted = { id, label: current?.label, spentUntil }
  const result = nextAccountInOrder({ accounts, current: exhausted, holds })
  // The switch owner records this only when it applies the selected account.
  if (result.kind === 'account') {
    const destinationQuotaId = accounts.find((account) => account.id === result.id)?.quotaId
    return { ...result, advance: { accountId: usageId, spentUntil }, destinationQuotaId }
  }
  return result
}
