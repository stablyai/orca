import { usageResetTimes } from '../../../shared/agent-usage/rate-limits/without-reset-windows'
import { validResetAt } from '../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  MIN_REFETCH_MS,
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  type ActiveProviderState,
  type ActiveRateLimitProvider
} from './service-types'

export function nextReset(args: {
  active: ActiveProviderState[]
  busy: boolean
  antigravityBusy: boolean
  admitted: ReadonlySet<ActiveRateLimitProvider>
  last: Record<ActiveRateLimitProvider, number>
  claudeCheckedAt: number | null
  codexGateAt: number
  fetchThrewAt: number
}): { at: number; provider?: ActiveRateLimitProvider } {
  let at = Infinity
  let provider: ActiveRateLimitProvider | undefined
  const stagger = Math.max(...Object.values(args.last)) + INACTIVE_CODEX_PROBE_STAGGER_MS
  for (const { provider: p, limits } of args.active) {
    if (
      !INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(p) ||
      (p === 'antigravity' ? args.antigravityBusy : args.busy)
    ) {
      continue
    }
    if (limits?.status !== 'ok' || args.admitted.has(p)) {
      continue
    }
    const checked = Math.max(
      limits.updatedAt,
      args.last[p],
      p === 'claude' ? (args.claudeCheckedAt ?? 0) : 0
    )
    const floor =
      Math.max(checked, args.fetchThrewAt, p === 'codex' ? args.codexGateAt : 0) + MIN_REFETCH_MS
    for (const raw of usageResetTimes(limits)) {
      const reset = validResetAt(raw)
      if (reset === null || reset <= checked) {
        continue
      }
      const due = Math.max(reset + 15_000, floor, stagger, limits.usageMetadata?.retryAtMs ?? 0)
      if (due < at) {
        at = due
        provider = p
      }
    }
  }
  return { at, provider }
}
