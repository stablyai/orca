import { ChatAccountUnavailableError } from './chat-account-unavailable'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import { chatAccountPolicy } from '../../../shared/agent-accounts/native-chat-account-routing'
import {
  normalizeProviderAccountOrder,
  type OrderedAccountProvider
} from '../../../shared/agent-accounts/provider-account-order'
import { subscriptionSpentUntil } from '../../../shared/agent-accounts/next-account-in-order'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import { usageSignedOutAt } from '../../../shared/agent-usage/rate-limits/usage-sign-out'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { canonicalPath, hasClaudeNonSubscriptionSettingsEnv } from './account-recovery-history'
import { hostSelectionId } from './host-account-mutation-queue'
import {
  latestAccountReading,
  recoveryModelWindow,
  spentUntilKnownReset
} from './next-account-resolution'
import { claudeRecoveryLogin, resolveCandidateLogin } from './next-account-sign-in'
import type { AccountSwitchSettings } from './automatic-switch-reason'

type Account = ClaudeManagedAccount | CodexManagedAccount
type Policy = NonNullable<ReturnType<typeof chatAccountPolicy>>

// Reserve before awaiting a login check so concurrent starts see each other's assignments.
export class ChatAccountAssignments {
  private readonly recent = new Map<string, string>()

  choose(ids: string[], policy: Policy, sessionId: string, previous?: string): string | undefined {
    const preferred = policy.mode === 'pin' ? policy.pin : undefined
    if (preferred) {
      return ids.includes(preferred) ? preferred : undefined
    }
    if (policy.mode !== 'spread') {
      return ids[0]
    }
    const prior = this.recent.get(sessionId) ?? previous
    if (prior && ids.includes(prior)) {
      this.reserve(sessionId, prior)
      return prior
    }
    const counts = new Map<string, number>()
    for (const id of this.recent.values()) {
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const next = ids.toSorted((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))[0]
    if (next) {
      this.reserve(sessionId, next)
    }
    return next
  }

  private reserve(key: string, id: string) {
    this.recent.delete(key)
    this.recent.set(key, id)
    if (this.recent.size > 512) {
      const oldest = this.recent.keys().next().value
      if (oldest !== undefined) {
        this.recent.delete(oldest)
      }
    }
  }
}

export async function resolveChatPoolAccount(input: {
  provider: OrderedAccountProvider
  record: AgentSessionRecord
  settings: AccountSwitchSettings
  policy: Policy
  assignments: ChatAccountAssignments
  launchEnv: NodeJS.ProcessEnv
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  launching: boolean
}) {
  const { provider, record, settings, policy, assignments, launchEnv, observations, launching } =
    input
  const accounts: readonly Account[] =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  const ordered = normalizeProviderAccountOrder(accounts, settings.providerAccountOrder?.[provider])
  const selected = hostSelectionId(provider, settings)
  const start = Math.max(
    0,
    ordered.findIndex((a) => a.id === selected)
  )
  const paused = readPausedAccountIds(settings, provider)
  const now = Date.now()
  const modelWindow = recoveryModelWindow([{ record }])
  const candidates = [...ordered.slice(start), ...ordered.slice(0, start)].filter((account) => {
    const block = switchDestinationBlock(account, paused)
    if (block === 'other-runtime' || (account.signedOutAt ?? -1) >= account.lastAuthenticatedAt) {
      return false
    }
    if (policy.mode === 'pin') {
      return account.id === policy.pin
    }
    if (block || (settings.accountCooldowns?.[provider]?.[account.id] ?? 0) > now) {
      return false
    }
    const reading = latestAccountReading(observations, account.id)
    if (!reading || reading.updatedAt < account.lastAuthenticatedAt) {
      return true
    }
    if ((usageSignedOutAt(reading) ?? -1) >= account.lastAuthenticatedAt) {
      return false
    }
    return now - reading.updatedAt <= STALE_THRESHOLD_MS
      ? subscriptionSpentUntil(reading, modelWindow, now) === undefined
      : !spentUntilKnownReset(reading, account, modelWindow, now)
  })
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const readClaudeLogin = router && claudeRecoveryLogin(router, launchEnv)
  while (candidates.length) {
    const id = assignments.choose(
      candidates.map((a) => a.id),
      policy,
      record.sessionId,
      record.launchedAccount?.accountId
    )
    const index = candidates.findIndex((a) => a.id === id)
    if (index === -1) {
      break
    }
    const [account] = candidates.splice(index, 1)
    const login = await resolveCandidateLogin({
      account,
      router,
      launchEnv,
      readClaudeLogin,
      resolveHome: canonicalPath,
      now,
      reuseEvidence: !launching
    })
    if (!login || login.covered || !(await login.checkLogin?.())) {
      continue
    }
    if (router && (await hasClaudeNonSubscriptionSettingsEnv(login.home))) {
      continue
    }
    return {
      accountId: account.id,
      home: {
        variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
        path: login.home
      }
    }
  }
  throw new ChatAccountUnavailableError(
    policy.mode === 'pin'
      ? 'The pinned account is unavailable. Sign in or change the account in /usage.'
      : 'No saved account is available for this chat. Check usage limits and signed-in accounts.'
  )
}

// A recovery pass must check the destination's cooldown even if the host still selects the source.
export function chatPoolIdentity(
  settings: Partial<AccountSwitchSettings>,
  record: AgentSessionRecord
) {
  const { provider, sessionId, location } = record
  if (
    (provider !== 'codex' && provider !== 'claude') ||
    !isNativeLocalLocation(location) ||
    !chatAccountPolicy(settings, provider, sessionId)
  ) {
    return undefined
  }
  return (home: AgentSessionAccountHome) => {
    const path = agentSessionAccountHomePath(home)
    if (!path) {
      return undefined
    }
    return provider === 'codex'
      ? settings.codexManagedAccounts?.find((a) => a.managedHomePath === path)?.id
      : settings.claudeManagedAccounts?.find(
          (a) => getClaudeProfileRouter()?.accountHome(a.id) === path
        )?.id
  }
}
