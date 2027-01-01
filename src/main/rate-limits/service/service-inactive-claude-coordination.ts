import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import {
  claudeRateLimitWaitMs,
  MAX_RATE_LIMIT_STRIKES,
  type ClaudeUsageAdmissionOutcome as Out
} from '../providers/claude/claude-usage-holds'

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
  /** 429s since menu passes began rotating, less one per clean pass; no one account sees them all. */
  sweepStrikes: number
  explicitRunId: number
  explicitFreshDenial: { runId: number; at: number } | null
  /** The account whose own answer last ended a menu pass. */
  lastDeniedId: string | null
  lastDeniedRetryId: string | null
  /** Held 400s the last pass skipped because nobody asked; a Refresh may retry them inside the debounce. */
  unretriedIds: ReadonlySet<string>
}
export const createInactiveClaudeCoord = (): InactiveClaudeCoordinatorState => ({
  activePass: null,
  queuedForce: null,
  lastFetchGen: -1,
  sweepRetryAtMs: 0,
  sweepStrikes: 0,
  explicitRunId: 0,
  explicitFreshDenial: null,
  lastDeniedId: null,
  lastDeniedRetryId: null,
  unretriedIds: new Set()
})

type Coord = InactiveClaudeCoordinatorState
export type ActiveClaudeOutcomeHooks = ReturnType<typeof bindActiveClaudeOutcome>

export const noteSweepRetry = (c: Coord, ms?: number) =>
  void (ms && ms > c.sweepRetryAtMs && (c.sweepRetryAtMs = ms))

/** Each 429 lengthens the wait for every saved account, as if one account had taken them all. */
export function noteSweepRefusal(c: Coord, isMenu: boolean, retryAtMs?: number, strikes = 1) {
  noteSweepRetry(c, retryAtMs)
  if (retryAtMs && (isMenu || c.sweepStrikes > 0)) {
    c.sweepStrikes = Math.min(MAX_RATE_LIMIT_STRIKES, Math.max(c.sweepStrikes + 1, strikes))
    noteSweepRetry(c, Date.now() + claudeRateLimitWaitMs(c.sweepStrikes))
  }
}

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

/** A denial ends the pass, so accounts take turns, starting after the last one denied. */
export function rotateAfter(
  accounts: readonly InactiveClaudeAccount[],
  deniedId: string | null
): InactiveClaudeAccount[] {
  const next = accounts.findIndex((a) => a.id === deniedId) + 1
  return [...accounts.slice(next), ...accounts.slice(0, next)]
}
