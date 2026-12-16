import type { OrderedAccountProvider as MP } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  clearFallbackCooldownAfterSuccess,
  clearFallbackCooldownsAfterReadings,
  hasActiveFallbackCooldown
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
type RateLimitsSource = {
  usageRateLimits(): RateLimitService | null
  onRateLimits: Set<(service: RateLimitService) => void>
}
export type AccountRecoveryOptions = {
  noteRecovered?: (p: MP, key: string, at: number) => void
  isSystemNonSubscription?: (p: MP) => boolean
  rateLimitsSource?: RateLimitsSource
}

const setBounded = <V>(map: Map<string, V>, key: string, value: V, limit: number) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    map.delete(map.keys().next().value!)
  }
}

export function createHostAccountRecovery(
  launchEnv: (p: MP) => Readonly<Record<string, string | undefined>>,
  rateLimitsSource?: RateLimitsSource
) {
  // In-memory only: after restart, a still-open guessed cut re-arms until the next recovery reading.
  const recoveredAt = new Map<string, number>()
  return {
    hasRecoveredAfter: (p: MP, key: string, since: number) =>
      (recoveredAt.get(`${p}:${key}`) ?? -Infinity) > since,
    options: {
      noteRecovered: (p, key, at) => {
        if (Number.isFinite(at)) {
          const id = `${p}:${key}`
          setBounded(recoveredAt, id, Math.max(recoveredAt.get(id) ?? -Infinity, at), 64)
        }
      },
      isSystemNonSubscription: (p) => {
        const env = { ...process.env, ...launchEnv(p) }
        return p === 'claude'
          ? CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => Boolean(env[name]?.trim()))
          : Boolean(env.OPENAI_API_KEY?.trim())
      },
      rateLimitsSource
    } satisfies AccountRecoveryOptions
  }
}

export function createAccountRecoveryDeps(
  settings: () => RecoverySettings,
  rateLimits: () => UsageReader | null,
  updateSettings: ((patch: Partial<GlobalSettings>) => void) | undefined,
  options?: AccountRecoveryOptions
) {
  const attach = (s: UsageReader): (() => void) =>
    s.onStateChange && updateSettings
      ? s.onStateChange(() => {
          const now = Date.now()
          for (const p of ['claude', 'codex'] as const) {
            if (!hasActiveFallbackCooldown(settings(), p, now)) {
              continue
            }
            const patch = clearFallbackCooldownsAfterReadings(
              settings(),
              p,
              s.cachedAccountUsage(p, true)
            )
            if (patch) {
              updateSettings(patch)
            }
          }
        })
      : () => {}
  return {
    noteTurnSucceeded: (record: SucceededRecord, startedAt: number) => {
      try {
        const { provider, launchedAccount } = record
        if ((provider !== 'claude' && provider !== 'codex') || record.location.wslDistro !== null) {
          return
        }
        const key =
          launchedAccount?.route === 'managed' && launchedAccount.accountId
            ? launchedAccount.accountId
            : launchedAccount?.route === 'system' && !options?.isSystemNonSubscription?.(provider)
              ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
              : undefined
        if (key === undefined) {
          return
        }
        options?.noteRecovered?.(provider, key, startedAt)
        const patch = clearFallbackCooldownAfterSuccess(settings(), provider, key, startedAt)
        if (patch) {
          updateSettings?.(patch)
        }
      } catch {
        // Recovery must never disrupt the shared turn-completion broadcast.
      }
    },
    subscribeFallbackCooldownUsageRecovery: () => {
      if (!updateSettings) {
        return () => {}
      }
      const source = options?.rateLimitsSource
      let stop: (() => void) | undefined
      const bind = (s: UsageReader | null) => {
        stop?.()
        stop = s ? attach(s) : undefined
      }
      bind(source ? source.usageRateLimits() : rateLimits())
      source?.onRateLimits.add(bind)
      return () => {
        source?.onRateLimits.delete(bind)
        stop?.()
      }
    }
  }
}

export function subscribeAccountRecoveryFeed(
  host: Pick<StructuredAgentSessionHost, 'subscribeTurnCompletions'>,
  store: { hostId: string; getRecord: (sessionId: string) => AgentSessionRecord | null },
  noteTurnSucceeded: ((record: AgentSessionRecord, startedAt: number) => void) | undefined,
  subscribeUsageRecovery?: () => () => void
): () => void {
  const seen = new Map<string, { running: number | null; idle: number; started: number | null }>()
  const stopTurns = noteTurnSucceeded
    ? host.subscribeTurnCompletions({
        id: 'host-account-recovery',
        onObserved: (id, isRunning) => {
          const now = Date.now()
          const cur = seen.get(id)
          if (isRunning && (!cur || cur.running === null)) {
            setBounded(
              seen,
              id,
              { running: cur ? now : 0, idle: cur?.idle ?? 0, started: cur?.started ?? null },
              256
            )
          } else if (!isRunning && (!cur || cur.running !== null)) {
            setBounded(seen, id, { running: null, idle: now, started: cur?.running ?? null }, 256)
          }
        },
        onClosed: (id) => seen.delete(id),
        emit: (event) => {
          if (event.type !== 'completion' || event.completion.outcome !== 'success') {
            return
          }
          const id = event.completion.sessionId
          const cur = seen.get(id)
          const observed = cur?.started ?? cur?.idle ?? 0
          if (cur) {
            cur.started = null
            if (cur.running === null) {
              cur.idle = Date.now()
            }
          }
          const record = store.getRecord(id)
          const at =
            record?.location.executionHostId === store.hostId
              ? Math.max(observed, record.createdAt ?? 0)
              : 0
          if (record && at > 0) {
            noteTurnSucceeded(record, at)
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
