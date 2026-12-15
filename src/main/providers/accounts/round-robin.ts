import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { LegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { resolveNextHostAccount } from './next-account-resolution'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

type Settings = Pick<GlobalSettings, 'roundRobinAccounts' | 'accountCooldowns'> &
  Parameters<typeof resolveNextHostAccount>[0]['settings']
type Start = {
  sessionId: string
  provider: OrderedAccountProvider
  location: Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'>
  launchEnv: NodeJS.ProcessEnv
  inheritedEnv?: () => Promise<NodeJS.ProcessEnv>
  model?: string
  settings: () => Settings
  existing: () => AgentSessionRecord | null | undefined
  loadRecord?: () => Promise<AgentSessionRecord | null | undefined>
  usage: () => ReturnType<RateLimitService['cachedAccountUsage']> | undefined
}
type Pin = LegacyAgentSessionAccountHome & { roundRobinAccountId: string }

export function roundRobinPin(record: AgentSessionRecord): Pin | undefined {
  const home = record.accountHome
  if (home && 'roundRobinAccountId' in home && home.roundRobinAccountId) {
    return { ...home, roundRobinAccountId: home.roundRobinAccountId }
  }
  return undefined
}

export function explicitLogin({ provider, launchEnv }: Pick<Start, 'provider' | 'launchEnv'>) {
  const keys =
    provider === 'codex'
      ? ['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY']
      : ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_CUSTOM_HEADERS', ...CLAUDE_NON_SUBSCRIPTION_ENV]
  return keys.some((key) => readEnvironmentVariable(launchEnv, key, process.platform)?.trim())
}

/** One lane per runtime and provider. Bridge concurrent create retries until the record is durable. */
export class RoundRobinLane {
  private tail = Promise.resolve()
  private last?: string
  private readonly recent = new Map<string, Pin>()

  start(input: Start): Promise<Pin | undefined> {
    const result = this.tail.then(() => this.assign(input))
    this.tail = result.then(
      () => {},
      () => {}
    )
    return result
  }

  private async assign(input: Start): Promise<Pin | undefined> {
    const { location, sessionId, provider, launchEnv, model } = input
    if (!isNativeLocalLocation(location)) {
      return
    }
    const existing = input.existing()
    if (existing) {
      return existing.provider === provider ? roundRobinPin(existing) : undefined
    }
    const pending = this.recent.get(sessionId)
    if (pending) {
      return pending
    }
    const settings = input.settings()
    const policy = settings.roundRobinAccounts?.[provider]
    if (policy?.enabled !== true || explicitLogin(input)) {
      return
    }
    const stored = await input.loadRecord?.()
    if (stored) {
      return stored.provider === provider ? roundRobinPin(stored) : undefined
    }
    if (input.inheritedEnv && explicitLogin({ provider, launchEnv: await input.inheritedEnv() })) {
      return
    }
    const ids = Array.isArray(policy.ids) ? policy.ids : []
    const result = await resolveNextHostAccount({
      provider,
      settings,
      observations: input.usage(),
      cooldowns: settings.accountCooldowns?.[provider],
      launchEnv,
      affectedChats: [],
      now: Date.now(),
      roundRobin: { ids, after: this.last, model }
    })
    const latest = input.settings()
    if (
      latest.roundRobinAccounts !== settings.roundRobinAccounts ||
      latest.pausedAccounts !== settings.pausedAccounts ||
      latest.accountCooldowns !== settings.accountCooldowns ||
      latest.providerAccountOrder !== settings.providerAccountOrder ||
      latest.codexManagedAccounts !== settings.codexManagedAccounts ||
      latest.claudeManagedAccounts !== settings.claudeManagedAccounts
    ) {
      throw new Error('Account settings changed. Try starting the chat again.')
    }
    if (!('candidate' in result) || !result.home) {
      throw new Error(
        'No eligible Round Robin account. Check sign-in, usage and participation in AI Provider Accounts.'
      )
    }
    const pin = {
      variable: provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR',
      path: result.home,
      roundRobinAccountId: result.candidate.id
    }
    this.last = pin.roundRobinAccountId
    this.recent.set(sessionId, pin)
    if (this.recent.size > 256) {
      this.recent.delete(this.recent.keys().next().value!)
    }
    return pin
  }
}
