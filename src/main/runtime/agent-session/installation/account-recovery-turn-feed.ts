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
        const env = p === 'claude' ? launchEnv(p) : undefined
        return Boolean(
          env &&
          CLAUDE_NON_SUBSCRIPTION_ENV.some((n) => (n in env ? env[n] : process.env[n])?.trim())
        )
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
  return {
    noteTurnSucceeded: (
      record: Pick<AgentSessionRecord, 'provider' | 'launchedAccount' | 'location'>,
      startedAt: number
    ) => {
      try {
        const { provider: p, launchedAccount: acc } = record
        if ((p !== 'claude' && p !== 'codex') || record.location.wslDistro !== null) {
          return
        }
        const key =
          acc?.route === 'managed' && acc.accountId
            ? acc.accountId
            : acc?.route === 'system' && !options?.isSystemNonSubscription?.(p)
              ? HOST_SYSTEM_DEFAULT_USAGE_IDS[p]
              : undefined
        if (key === undefined) {
          return
        }
        options?.noteRecovered?.(p, key, startedAt)
        const patch = clearFallbackCooldownAfterSuccess(settings(), p, key, startedAt)
        if (patch) {
          updateSettings?.(patch)
        }
      } catch (error) {
        console.warn('[accounts] Fallback cooldown recovery failed:', error)
      }
    },
    subscribeFallbackCooldownUsageRecovery: () => {
      const source = options?.rateLimitsSource
      let stop: (() => void) | undefined
      const bind = (s: UsageReader | null) => {
        stop?.()
        stop =
          s?.onStateChange && updateSettings
            ? s.onStateChange(() => {
                const now = Date.now()
                for (const p of ['claude', 'codex'] as const) {
                  const patch = hasActiveFallbackCooldown(settings(), p, now)
                    ? clearFallbackCooldownsAfterReadings(
                        settings(),
                        p,
                        s.cachedAccountUsage(p, true)
                      )
                    : null
                  if (patch) {
                    updateSettings(patch)
                  }
                }
              })
            : undefined
      }
      if (updateSettings) {
        bind(source ? source.usageRateLimits() : rateLimits())
        source?.onRateLimits.add(bind)
      }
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
  const seen = new Map<
    string,
    { run: number | null; idle: number; start: number | null; turn?: string }
  >()
  const put = (
    id: string,
    v: { run: number | null; idle: number; start: number | null; turn?: string }
  ) => setBounded(seen, id, v, 256)
  const stopTurns = noteTurnSucceeded
    ? host.subscribeTurnCompletions({
        id: 'host-account-recovery',
        onObserved: (id, isRunning) => {
          const cur = seen.get(id)
          if (isRunning && (!cur || cur.run === null)) {
            put(id, {
              ...cur,
              run: cur ? Date.now() : 0,
              idle: cur?.idle ?? 0,
              start: cur?.start ?? null
            })
          } else if (!isRunning && (!cur || cur.run !== null)) {
            put(id, { ...cur, run: null, idle: Date.now(), start: cur?.run ?? null })
          }
        },
        onClosed: (id) => seen.delete(id),
        emit: (event) => {
          if (event.type !== 'completion' || event.completion.outcome !== 'success') {
            return
          }
          const { sessionId: id, turnId } = event.completion
          const cur = seen.get(id)
          if (cur?.turn === turnId) {
            return
          }
          const observed = cur?.start ?? cur?.idle ?? 0
          const idle = cur && cur.run !== null ? cur.idle : Date.now()
          put(id, { run: cur?.run ?? null, idle, start: null, turn: turnId })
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
