import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { ClaudeUsageAdmissionOutcome as Out } from '../providers/claude/claude-usage-holds'

export type Def = PromiseWithResolvers<void>
export type ActivePass = {
  promise: Promise<void>
  generation: number
  nativeChatPreview: boolean
  /** The accounts a switch asked for; the menu cannot join such a pass. */
  only?: ReadonlySet<string>
  /** Set when a forced request joins, so the running pass still retries held 400s. */
  force: boolean
  isAborted: () => boolean
  abort: () => void
}
type QueuedPass = {
  nativeChatPreview: boolean
  force: boolean
  only?: ReadonlySet<string>
  deferred: Def
}

export type InactiveClaudeCoordinatorState = {
  activePass: ActivePass | null
  queuedForce: QueuedPass | null
  lastFetchGen: number
  sweepRetryAtMs: number
  explicitRunId: number
  explicitFreshDenial: { runId: number; at: number } | null
  lastDeniedAccountId: string | null
  lastDeniedRetryId: string | null
  /** Held 400s the last pass skipped because nobody asked; a Refresh may retry them inside the debounce. */
  unretriedIds: ReadonlySet<string>
}
export const createInactiveClaudeCoord = (): InactiveClaudeCoordinatorState => ({
  activePass: null,
  queuedForce: null,
  lastFetchGen: -1,
  sweepRetryAtMs: 0,
  explicitRunId: 0,
  explicitFreshDenial: null,
  lastDeniedAccountId: null,
  lastDeniedRetryId: null,
  unretriedIds: new Set()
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

/** A refusal ends the pass, so the next account gets the first chance after the wait. */
export function rotateAfterDenial(
  accounts: readonly InactiveClaudeAccount[],
  lastDeniedId: string | null
): readonly InactiveClaudeAccount[] {
  const next = lastDeniedId === null ? 0 : accounts.findIndex((a) => a.id === lastDeniedId) + 1
  return next ? [...accounts.slice(next), ...accounts.slice(0, next)] : accounts
}
