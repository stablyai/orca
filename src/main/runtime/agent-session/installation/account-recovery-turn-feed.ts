import type { OrderedAccountProvider as MP } from '../../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  activeCooldownKeys,
  clearFallbackCooldownAfterSuccess,
  clearFallbackCooldownsAfterReadings,
  effectiveProviderCooldowns,
  hasActiveFallbackCooldown
} from '../../../../shared/settings/account-fallback-cooldowns'
import type { AutomaticAccountSwitchProvider } from '../../../../shared/settings/host-owned-settings'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
type Cooldowns = Partial<Pick<GlobalSettings, 'accountCooldowns' | 'accountFallbackCooldowns'>>
type UsageReader = Pick<RateLimitService, 'cachedAccountUsage'> &
  Partial<Pick<RateLimitService, 'onUsageRevision'>>
export type AccountRecoveryOptions = {
  noteRecovered?: (p: MP, key: string, at: number) => void
  isNonSubscription?: (p: MP) => boolean
  rateLimitsSource?: {
    usageRateLimits(): RateLimitService | null
    onRateLimits: Set<(service: RateLimitService) => void>
  }
}
type Seen = [run: number | null, idle: number, start: number | null, paused: boolean, turn?: string]
const setBounded = <V>(map: Map<string, V>, key: string, value: V, limit: number) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    map.delete(map.keys().next().value!)
  }
}
export function createHostAccountRecovery(
  settings: () => Cooldowns,
  launchEnv: (p: MP) => Readonly<Record<string, string | undefined>>,
  rateLimitsSource?: AccountRecoveryOptions['rateLimitsSource']
) {
  // In-memory only: after restart, a still-open guessed cut re-arms until the next recovery reading.
  const recoveredAt = new Map<string, number>()
  const obs = (p: MP) => rateLimitsSource?.usageRateLimits()?.cachedAccountUsage(p, true)
  return {
    hasRecoveredAfter: (p: MP, key: string, since: number) =>
      (recoveredAt.get(`${p}:${key}`) ?? -Infinity) > since,
    activeCooldownKeys: (p: AutomaticAccountSwitchProvider, now: number) =>
      activeCooldownKeys(settings(), p, obs, now),
    readCooldowns: (p: string) =>
      p === 'claude' || p === 'codex'
        ? effectiveProviderCooldowns(settings(), p, obs, Date.now())
        : p === 'antigravity' || p === 'devin' || p === 'opencode'
          ? settings().accountCooldowns?.[p]
          : undefined,
    options: {
      noteRecovered: (p, key, at) => {
        if (Number.isFinite(at)) {
          const id = `${p}:${key}`
          setBounded(recoveredAt, id, Math.max(recoveredAt.get(id) ?? -Infinity, at), 64)
        }
      },
      isNonSubscription: (p) => {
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
  settings: () => Cooldowns,
  rateLimits: () => UsageReader | null,
  updateSettings: ((patch: Partial<GlobalSettings>) => void) | undefined,
  options?: AccountRecoveryOptions
) {
  return {
    noteTurnSucceeded: (
      rec: Pick<AgentSessionRecord, 'provider' | 'launchedAccount' | 'location'>,
      at: number
    ) => {
      try {
        const { provider: p, launchedAccount: acc } = rec
        if ((p !== 'claude' && p !== 'codex') || rec.location.wslDistro !== null) {
          return
        }
        const key = options?.isNonSubscription?.(p)
          ? undefined
          : acc?.route === 'managed' && acc.accountId
            ? acc.accountId
            : acc?.route === 'system'
              ? HOST_SYSTEM_DEFAULT_USAGE_IDS[p]
              : undefined
        if (key === undefined) {
          return
        }
        options?.noteRecovered?.(p, key, at)
        const patch = clearFallbackCooldownAfterSuccess(settings(), p, key, at)
        if (patch) {
          updateSettings?.(patch)
        }
      } catch (error) {
        console.warn('[accounts] Fallback cooldown recovery failed:', error)
      }
    },
    subscribeFallbackCooldownUsageRecovery: () => {
      if (!updateSettings) {
        return () => {}
      }
      const source = options?.rateLimitsSource
      let stop: (() => void) | undefined
      const sweep = (s: UsageReader) => {
        const now = Date.now()
        for (const p of ['claude', 'codex'] as const) {
          const patch = hasActiveFallbackCooldown(settings(), p, now)
            ? clearFallbackCooldownsAfterReadings(settings(), p, s.cachedAccountUsage(p, true))
            : null
          if (patch) {
            updateSettings(patch)
          }
        }
      }
      const bind = (s: UsageReader | null) => {
        stop?.()
        stop = s ? (sweep(s), s.onUsageRevision?.(() => sweep(s))) : undefined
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
  const seen = new Map<string, Seen>()
  const put = (id: string, ...entry: Seen) => seen.set(id, entry)
  const stopTurns = noteTurnSucceeded
    ? host.subscribeTurnCompletions({
        id: 'host-account-recovery',
        onObserved: (id, running, awaiting = false) => {
          const c = seen.get(id)
          if (running && (!c || c[0] === null)) {
            const r = c?.[3] ? (c[2] ?? c[1]) : null
            put(id, c ? (r ?? Date.now()) : 0, c?.[1] ?? 0, r, false, c?.[4])
          } else if (!running && (!c || c[0] !== null || c[3] !== awaiting)) {
            const idle = !c ? (awaiting ? 0 : Date.now()) : awaiting ? c[1] : Date.now()
            const start = !c
              ? awaiting
                ? 0
                : null
              : c[0] !== null || c[3]
                ? (c[2] ?? c[0] ?? c[1])
                : c[1]
            put(id, null, idle, start, awaiting, c?.[4])
          }
        },
        onClosed: (id) => seen.delete(id),
        emit: (event) => {
          if (event.type !== 'completion') {
            return
          }
          const { sessionId: id, turnId, outcome } = event.completion
          const c = seen.get(id)
          if (c?.[4] === turnId) {
            return
          }
          const idle = c && c[0] !== null ? c[1] : Date.now()
          put(id, c?.[0] ?? null, idle, null, c?.[3] ?? false, turnId)
          const rec = outcome === 'success' ? store.getRecord(id) : null
          const at =
            rec?.location.executionHostId === store.hostId
              ? Math.max(c?.[2] ?? c?.[1] ?? 0, rec.createdAt ?? 0)
              : 0
          if (rec && at > 0) {
            noteTurnSucceeded(rec, at)
          }
        }
      })
    : undefined
  const stopUsage = subscribeUsageRecovery?.()
  return () => {
    stopTurns?.()
    stopUsage?.()
    seen.clear()
  }
}
