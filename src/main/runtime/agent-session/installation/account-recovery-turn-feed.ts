import type { OrderedAccountProvider } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  clearFallbackCooldownAfterSuccess,
  clearFallbackCooldownsAfterReadings
} from '../../../../shared/settings/account-fallback-cooldowns'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

type SucceededRecord = Pick<AgentSessionRecord, 'provider' | 'launchedAccount' | 'location'>
type RecoverySettings = Partial<
  Pick<GlobalSettings, 'accountCooldowns' | 'accountFallbackCooldowns'>
>
type UsageReader = Pick<RateLimitService, 'cachedAccountUsage'> &
  Partial<Pick<RateLimitService, 'onStateChange'>>

export type AccountRecoveryOptions = {
  noteRecovered?: (provider: OrderedAccountProvider, key: string, at: number) => void
  isSystemNonSubscription?: (provider: OrderedAccountProvider) => boolean
}

export function createHostAccountRecovery(
  launchEnv: (provider: OrderedAccountProvider) => Readonly<Record<string, string | undefined>>
) {
  const recoveredAt = new Map<string, number>()
  const noteRecovered = (provider: OrderedAccountProvider, key: string, at: number) => {
    if (!Number.isFinite(at)) {
      return
    }
    const id = `${provider}:${key}`
    const next = Math.max(recoveredAt.get(id) ?? -Infinity, at)
    recoveredAt.delete(id)
    recoveredAt.set(id, next)
    if (recoveredAt.size > 64) {
      recoveredAt.delete(recoveredAt.keys().next().value!)
    }
  }
  const isSystemNonSubscription = (provider: OrderedAccountProvider) => {
    const env = { ...process.env, ...launchEnv(provider) }
    return provider === 'claude'
      ? CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => Boolean(env[name]?.trim()))
      : Boolean(env.OPENAI_API_KEY?.trim())
  }
  return {
    hasRecoveredAfter: (provider: OrderedAccountProvider, key: string, since: number) =>
      (recoveredAt.get(`${provider}:${key}`) ?? -Infinity) > since,
    options: { noteRecovered, isSystemNonSubscription } satisfies AccountRecoveryOptions
  }
}

export function createAccountRecoveryDeps(
  settings: () => RecoverySettings,
  rateLimits: () => UsageReader | null,
  updateSettings: ((patch: Partial<GlobalSettings>) => void) | undefined,
  options?: AccountRecoveryOptions
) {
  return {
    noteTurnSucceeded: (record: SucceededRecord, succeededAt: number) => {
      const { provider, launchedAccount } = record
      if ((provider !== 'claude' && provider !== 'codex') || record.location.wslDistro !== null) {
        return
      }
      const isSystem =
        launchedAccount?.route === 'system' && !options?.isSystemNonSubscription?.(provider)
      const key =
        launchedAccount?.route === 'managed' && launchedAccount.accountId
          ? launchedAccount.accountId
          : isSystem
            ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
            : undefined
      if (key === undefined) {
        return
      }
      options?.noteRecovered?.(provider, key, succeededAt)
      const patch = clearFallbackCooldownAfterSuccess(settings(), provider, key, succeededAt)
      if (patch) {
        updateSettings?.(patch)
      }
    },
    subscribeFallbackCooldownUsageRecovery: () => {
      const service = rateLimits()
      if (!service?.onStateChange || !updateSettings) {
        return () => {}
      }
      return service.onStateChange(() => {
        for (const p of ['claude', 'codex'] as const) {
          const fb = settings().accountFallbackCooldowns?.[p]
          const patch =
            fb && Object.keys(fb).length > 0
              ? clearFallbackCooldownsAfterReadings(settings(), p, service.cachedAccountUsage(p))
              : null
          if (patch) {
            updateSettings(patch)
          }
        }
      })
    }
  }
}

export function subscribeAccountRecoveryFeed(
  host: Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions'>,
  store: { hostId: string; getRecord: (sessionId: string) => AgentSessionRecord | null },
  noteTurnSucceeded: ((record: AgentSessionRecord, succeededAt: number) => void) | undefined,
  subscribeUsageRecovery?: () => () => void
): () => void {
  const stopTurns = noteTurnSucceeded
    ? host.subscribeTurnCompletions({
        id: 'host-account-recovery',
        emit: (event) => {
          if (event.type === 'completion' && event.completion.outcome === 'success') {
            const record = store.getRecord(event.completion.sessionId)
            if (record?.location.executionHostId === store.hostId) {
              noteTurnSucceeded(record, event.completion.completedAt)
            }
          }
        }
      })
    : undefined
  const stopUsage = subscribeUsageRecovery?.()
  return () => {
    stopTurns?.()
    stopUsage?.()
  }
}
