import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  laterAccountReset,
  nextAccountInOrder,
  subscriptionSpentUntil,
  type AccountOrderAdvance,
  type AccountRecoveryCandidate,
  type HostNextAccount,
  type NextAccountInOrder
} from '../../../shared/agent-accounts/next-account-in-order'
import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import {
  getObservedAccountUsage,
  type AccountUsageObservations
} from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { codexDatedRolloutRelativePath } from '../../codex/history/resume/codex-session-resume-home'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'

import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'

type LimitedChat = {
  record: AgentSessionRecord
  cut: { resetsAt?: number; fence?: number }
  transcriptPath?: string
}

export type AccountRecoveryRead = LimitedChat & {
  launchEnv: NodeJS.ProcessEnv
  signal?: AbortSignal
}

type RecoverySettings = Pick<
  Partial<GlobalSettings>,
  | 'claudeManagedAccounts'
  | 'codexManagedAccounts'
  | 'providerAccountOrder'
  | 'managedAccountDisplayNames'
>

type RecoveryDeps = {
  settings: () => RecoverySettings
  rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
  now: number
}

type RecoveryHistory = 'blocked' | 'reachable' | { projects: string }

async function canonicalPath(path: string): Promise<string | null> {
  return realpath(path).then(normalizeRuntimePathForComparison, () => null)
}

async function readRecoveryHistory(
  provider: OrderedAccountProvider,
  chats: readonly LimitedChat[]
): Promise<RecoveryHistory> {
  let projects: string | undefined
  for (const { record, transcriptPath } of chats) {
    if (record.provider !== provider || record.location.wslDistro !== null || !transcriptPath) {
      return 'blocked'
    }
    if (provider === 'claude') {
      const home = agentSessionAccountHomePath(record.accountHome)
      const root = home && (await canonicalPath(join(home, 'projects')))
      if (!root || (projects !== undefined && root !== projects)) {
        return 'blocked'
      }
      projects = root
    } else {
      const rollout = await realpath(transcriptPath).catch(() => null)
      if (!rollout || !codexDatedRolloutRelativePath(resolve(rollout, '../../../..'), rollout)) {
        return 'blocked'
      }
    }
  }
  return projects ? { projects } : 'reachable'
}

function freshAccountReading(
  observations: AccountUsageObservations<ProviderRateLimits> | undefined,
  accountId: string | null,
  now: number
) {
  const reading =
    observations &&
    getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })
  return reading && now - reading.updatedAt <= STALE_THRESHOLD_MS ? reading : null
}

function modelWindowFor(chats: readonly LimitedChat[]) {
  return chats.some(({ record }) => /^(?:claude-)?fable(?:-|$)/i.test(record.options?.model ?? ''))
    ? ('fableWeekly' as const)
    : undefined
}

async function readAccountCandidates(input: {
  provider: OrderedAccountProvider
  launchEnv: NodeJS.ProcessEnv
  settings: RecoverySettings
  observations: AccountUsageObservations<ProviderRateLimits> | undefined
  now: number
  currentHome: string | null
  currentId?: string | null
  chats: readonly LimitedChat[]
  holds?: ReadonlyMap<string | null, number | null>
  signal?: AbortSignal
}) {
  const { provider, launchEnv, settings, observations, now, currentHome, currentId, chats } = input
  const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  if (!roster.length) {
    return { accounts: [], current: undefined }
  }
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  const history = await readRecoveryHistory(provider, chats)
  const modelWindow = modelWindowFor(chats)
  const accounts: AccountRecoveryCandidate[] = []
  let current: Pick<AccountRecoveryCandidate, 'id' | 'label' | 'spentUntil'> | undefined
  for (const account of normalizeProviderAccountOrder(
    roster,
    settings.providerAccountOrder?.[provider]
  )) {
    input.signal?.throwIfAborted()
    const runtime =
      'managedAuthPath' in account ? account.managedAuthRuntime : account.managedHomeRuntime
    const label =
      getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
      account.email
    if (account.id === currentId) {
      const reading = freshAccountReading(observations, currentId, now)
      current = {
        id: account.id,
        label,
        spentUntil: subscriptionSpentUntil(reading, modelWindow, now)
      }
      continue
    }
    if (
      runtime === 'wsl' ||
      (provider === 'claude' && !router) ||
      ('managedHomePath' in account && parseWslUncPath(account.managedHomePath))
    ) {
      // Never probe a different runtime's home from the execution host.
      accounts.push({ id: account.id, label, signedIn: true, canOpen: false })
      continue
    }
    let reading = freshAccountReading(observations, account.id, now)
    let quotaId: null | undefined
    let home: string
    let signedIn: boolean
    if ('managedAuthPath' in account && readClaudeLogin) {
      const login = await readClaudeLogin(account)
      home = login.home
      signedIn = login.signedIn
      if (login.covered) {
        quotaId = null
        reading = freshAccountReading(observations, null, now)
      }
    } else if ('managedHomePath' in account) {
      home = account.managedHomePath
      signedIn = await hasCodexSubscription(account)
    } else {
      continue
    }
    const spentUntil = subscriptionSpentUntil(reading, modelWindow, now)
    if (
      currentHome !== null &&
      (currentHome === normalizeRuntimePathForComparison(home) ||
        currentHome === (await canonicalPath(home)))
    ) {
      current ??= { id: account.id, label, spentUntil }
      continue
    }
    const failure = reading?.usageMetadata?.failureKind
    signedIn &&= failure !== 'missing-credentials' && failure !== 'stale-token'
    const canOpen =
      signedIn &&
      (history === 'reachable' ||
        (typeof history === 'object' &&
          history.projects === (await canonicalPath(join(home, 'projects')))))
    accounts.push({ id: account.id, label, signedIn, canOpen, spentUntil, quotaId })
    if (
      signedIn &&
      (history === 'blocked' ||
        (canOpen &&
          spentUntil === undefined &&
          !input.holds?.has(quotaId === null ? null : account.id)))
    ) {
      break
    }
  }
  return { accounts, current }
}

export async function resolveNextAccount(
  input: AccountRecoveryRead,
  deps: RecoveryDeps
): Promise<NextAccountInOrder | undefined> {
  const { record, cut, launchEnv } = input
  const provider = record.provider
  if (provider !== 'claude' && provider !== 'codex') {
    return undefined
  }
  const settings = deps.settings()
  const hit = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  if (hit.relaunched) {
    return undefined
  }
  if (record.location.wslDistro !== null) {
    const accounts =
      provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
    return accounts?.length ? { kind: 'blocked' } : { kind: 'none' }
  }
  const home = agentSessionAccountHomePath(hit.home ?? record.accountHome)
  const { accounts, current } = await readAccountCandidates({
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
    signal: input.signal
  })
  const cutReset = cut.resetsAt !== undefined && cut.resetsAt > deps.now ? cut.resetsAt : undefined
  const spentUntil =
    laterAccountReset(cutReset, current?.spentUntil) ??
    (cut.resetsAt === undefined || current?.spentUntil === null ? null : undefined)
  return deps.settings() === settings
    ? nextAccountInOrder({
        accounts,
        current: {
          id: hit.accountId ?? current?.id,
          label: current?.label,
          spentUntil
        }
      })
    : undefined
}

export async function resolveNextAccountForHost(
  input: {
    provider: OrderedAccountProvider
    launchEnv: NodeJS.ProcessEnv
    activeAccount: { id: string | null; home: string; coveredBySystemDefault?: boolean }
    affectedChats: readonly LimitedChat[]
    advances: readonly AccountOrderAdvance[]
  },
  deps: RecoveryDeps
): Promise<HostNextAccount | undefined> {
  const { provider, launchEnv, affectedChats, advances, activeAccount } = input
  const settings = deps.settings()
  const { id, home } = activeAccount
  const usageId = activeAccount.coveredBySystemDefault ? null : id
  const observations = deps.rateLimits?.cachedAccountUsage(provider)
  const reading = freshAccountReading(observations, usageId, deps.now)
  const spentUntil = subscriptionSpentUntil(reading, undefined, deps.now)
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
    holds
  })
  if (
    deps.settings() !== settings ||
    freshAccountReading(deps.rateLimits?.cachedAccountUsage(provider), usageId, deps.now) !==
      reading
  ) {
    return undefined
  }
  const result = nextAccountInOrder({
    accounts,
    current: { id, label: current?.label, spentUntil },
    holds
  })
  // The switch owner records this only when it applies the selected account.
  return result.kind === 'account'
    ? { ...result, advance: { accountId: usageId, spentUntil } }
    : result
}
