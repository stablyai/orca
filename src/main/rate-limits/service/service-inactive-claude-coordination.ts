import type { ProviderRateLimits as Limits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { ClaudeUsageAdmissionOutcome as Out } from '../providers/claude/claude-usage-holds'

export type Def = PromiseWithResolvers<void>
export type ActivePass = {
  promise: Promise<void>
  generation: number
  nativeChatPreview: boolean
  isAborted: () => boolean
  abort: () => void
}
type QueuedPass = { nativeChatPreview: boolean; force: boolean; deferred: Def }

export type InactiveClaudeCoordinatorState = {
  activePass: ActivePass | null
  queuedForce: QueuedPass | null
  lastFetchGen: number
  sweepRetryAtMs: number
  explicitRunId: number
  explicitFreshDenial: { runId: number; at: number } | null
  lastDeniedId: string | null
}
export const createInactiveClaudeCoord = (): InactiveClaudeCoordinatorState => ({
  activePass: null,
  queuedForce: null,
  lastFetchGen: -1,
  sweepRetryAtMs: 0,
  explicitRunId: 0,
  explicitFreshDenial: null,
  lastDeniedId: null
})

type Coord = InactiveClaudeCoordinatorState
export type ActiveClaudeOutcomeHooks = ReturnType<typeof bindActiveClaudeOutcome>

export const noteSweepRetry = (c: Coord, ms?: number) =>
  void (ms && ms > c.sweepRetryAtMs && (c.sweepRetryAtMs = ms))

export function bindActiveClaudeOutcome(c: Coord, explicit: boolean, isCurrent = () => true) {
  if (explicit && isCurrent() && c.explicitFreshDenial?.runId !== c.explicitRunId) {
    c.explicitFreshDenial = null
  }
  const deny = (r?: number) => {
    noteSweepRetry(c, r)
    if (explicit && isCurrent()) {
      c.explicitFreshDenial = { runId: c.explicitRunId, at: Date.now() }
    }
  }
  const onAdmissionOutcome = (o: Out, r?: number) =>
    o === 'fresh-http-denial' ? deny(r) : noteSweepRetry(c, o === 'cached-429-hold' ? r : 0)
  return { onFreshDenial: deny, onAdmissionOutcome }
}

/** Forced reads can retry a held 400, and a denial ends the pass, so failing accounts go last and take turns. */
export function orderForcedInactiveClaudeAccounts(
  c: Coord,
  accounts: InactiveClaudeAccount[],
  cache: ReadonlyMap<string, Limits>
): InactiveClaudeAccount[] {
  const isFailing = (a: InactiveClaudeAccount) => cache.get(a.id)?.status === 'error'
  const failing = accounts.filter(isFailing)
  const next = failing.findIndex((a) => a.id === c.lastDeniedId) + 1
  return [
    ...accounts.filter((a) => !isFailing(a)),
    ...failing.slice(next),
    ...failing.slice(0, next)
  ]
}
