import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { normalizeClaudeRuntimeSelection } from '../../../claude-accounts/selection/runtime-selection'
import { sameAccountHome } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { rateLimitShowsRoom } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'

type FallbackSettings = Partial<
  Pick<
    GlobalSettings,
    | 'nativeChatUsageLimitAccountFallback'
    | 'codexManagedAccounts'
    | 'claudeManagedAccounts'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
  >
>

export type AdditionalFallbackSource = {
  selectedId: string | null
  accounts: readonly { id: string }[]
  read: (id: string) => Promise<ProviderRateLimits | null>
  apply: (id: string) => Promise<boolean>
  maxReadingAgeMs: number
}

export class UsageLimitAccountFallback {
  private readonly checked = new Map<string, { key: string; at: number }>()

  constructor(
    private readonly deps: {
      additionalSource?: (
        record: AgentSessionRecord,
        turnEndedAt?: number
      ) => Promise<AdditionalFallbackSource | null>
      settings: () => FallbackSettings
      usage: () => Pick<RateLimitService, 'readUsageLimitFallbackAccount'> | null
      select: (provider: 'claude' | 'codex', accountId: string) => Promise<void>
      launchEnvironment: (record: AgentSessionRecord) => Promise<Record<string, string | undefined>>
      launchHome: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
      now?: () => number
    }
  ) {}

  prepare = async (
    record: AgentSessionRecord,
    turnEndedAt?: number
  ): Promise<(() => Promise<boolean>) | null> => {
    const provider = record.provider
    const service = this.deps.usage()
    if (
      (provider !== 'codex' && provider !== 'claude' && provider !== 'antigravity') ||
      record.location.wslDistro
    ) {
      return null
    }
    const settings = this.deps.settings()
    const config = settings.nativeChatUsageLimitAccountFallback
    const priority = config?.[provider] ?? []
    if (priority.length === 0) {
      return null
    }
    const now = this.deps.now?.() ?? Date.now()
    const key = JSON.stringify([provider, priority, config?.checkIntervalMinutes])
    const previous = this.checked.get(provider)
    const last = previous?.key === key ? previous.at : undefined
    const interval = Math.max(1, Math.min(60, config?.checkIntervalMinutes ?? 1)) * 60_000
    if (last !== undefined && now >= last && now - last < interval) {
      return null
    }
    const additional =
      provider === 'antigravity' ? await this.deps.additionalSource?.(record, turnEndedAt) : null
    if (provider === 'antigravity') {
      if (!additional) {
        return null
      }
    } else {
      const home = await this.deps.launchHome(record)
      if (
        !service ||
        !home ||
        !sameAccountHome(home, record.launchedAccount?.accountHome ?? record.accountHome)
      ) {
        return null
      }
    }
    const usesSubscription = async () => {
      if (provider !== 'claude') {
        return true
      }
      const env = await this.deps.launchEnvironment(record)
      return !CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => env[name]?.trim())
    }
    if (!(await usesSubscription())) {
      return null
    }
    this.checked.set(provider, { key, at: now })
    const selected = (snapshot: FallbackSettings) =>
      provider === 'codex'
        ? normalizeCodexRuntimeSelection(snapshot).host
        : normalizeClaudeRuntimeSelection(snapshot).host
    const selectedId = additional?.selectedId ?? selected(settings)
    const accounts =
      additional?.accounts ??
      (provider === 'codex' ? settings.codexManagedAccounts : settings.claudeManagedAccounts)
    for (const id of new Set(priority)) {
      if (id === selectedId) {
        continue
      }
      const account = accounts?.find((a) => a.id === id)
      if (
        !account ||
        ('managedHomeRuntime' in account && account.managedHomeRuntime === 'wsl') ||
        ('managedAuthRuntime' in account && account.managedAuthRuntime === 'wsl')
      ) {
        continue
      }
      const startedAt = this.deps.now?.() ?? Date.now()
      const reading = await (
        additional
          ? additional.read(id)
          : service && provider !== 'antigravity'
            ? service.readUsageLimitFallbackAccount(provider, id)
            : Promise.resolve(null)
      ).catch(() => null)
      if (
        !reading ||
        reading.provider !== provider ||
        reading.status !== 'ok' ||
        reading.updatedAt < startedAt - (additional?.maxReadingAgeMs ?? 0) ||
        reading.updatedAt > (this.deps.now?.() ?? Date.now()) ||
        reading.usageMetadata?.source === 'live-session' ||
        !rateLimitShowsRoom(reading) ||
        (provider === 'antigravity' && reading.buckets?.some((bucket) => bucket.usedPercent >= 100))
      ) {
        continue
      }
      if (!(await usesSubscription())) {
        return null
      }
      return async () => {
        const current = this.deps.settings()
        if (
          JSON.stringify(current.nativeChatUsageLimitAccountFallback) !== JSON.stringify(config)
        ) {
          return false
        }
        if (additional) {
          return additional.apply(id)
        }
        const currentAccounts =
          provider === 'codex' ? current.codexManagedAccounts : current.claudeManagedAccounts
        if (
          selected(current) !== selectedId ||
          JSON.stringify(current.nativeChatUsageLimitAccountFallback) !== JSON.stringify(config) ||
          currentAccounts?.find((a) => a.id === id) !== account
        ) {
          return false
        }
        if (provider === 'antigravity') {
          return false
        }
        await this.deps.select(provider, id)
        return true
      }
    }
    return null
  }
}
