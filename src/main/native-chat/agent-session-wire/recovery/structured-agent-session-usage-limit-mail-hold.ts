// Host-side verdict and wake tracking for releasing never-lifting usage-limit mail holds (#73499).
import {
  USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS,
  type JournalUsageLimitMailHoldFacts
} from '../../agent-session-journal/queued-messages/usage-limit-mail-hold-facts'
import {
  attemptIdentity,
  switchFreeIdentity,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  cancelsCut,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'

export type UsageLimitMailHoldVerdict = 'released' | 'blocked' | 'none'

type EvaluateArgs = {
  host: UsageLimitContinueDeps['host']
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
  id: string
  cut: HostUsageLimitCut | null
  now: number
}

/** Decide whether a usage-limit cut's mail hold is released, still blocked by quota, or active/unknown. */
export function evaluateUsageLimitMailHold(args: EvaluateArgs): UsageLimitMailHoldVerdict {
  const { host, holds, attempts, id, cut, now } = args
  if (!cut || cut.signedOut || cut.switchOnly) {
    return 'none'
  }
  const record = host.store.getRecord(id)
  if (!record) {
    return 'none'
  }
  const superseded = host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) === true
  const cancelled = cancelsCut(record.usageLimitContinueCancel, cut)
  // Strict === false so minimal test rigs without usageLimitAutoContinue keep active holds.
  const autoContinueOff = host.usageLimitAutoContinue?.isEnabled() === false
  const ephemeral = host.ephemeralSession?.(id) === true
  const attempt = attempts.get(id)
  const exhausted =
    cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
    (attempt?.identity === switchFreeIdentity(cut) &&
      (attempt.count >= 5 || attempt.unconfirmed === true))
  if (!superseded && !cancelled && !autoContinueOff && !ephemeral && !exhausted) {
    return 'none'
  }
  if (superseded) {
    return 'released'
  }
  const effective = holds.withSwitchReset(id, cut)
  if (effective.resetsAt !== undefined) {
    const hold = holds.verdict(id, { ...effective, resetsAt: effective.resetsAt }, now)
    // Preserve a known future deadline even when unknownReset is set (e.g. relaunched cuts).
    if (hold.resetsAt > now) {
      return 'blocked'
    }
    if (!hold.unknownReset) {
      return 'released'
    }
  }
  return cut.turnEndedAt !== undefined && now - cut.turnEndedAt >= USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS
    ? 'released'
    : 'blocked'
}

type TrackerDeps = {
  host: UsageLimitContinueDeps['host']
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
  now: () => number
  onReleased?: (id: string) => void | Promise<void>
}

export class UsageLimitMailHoldTracker {
  private readonly released = new Map<string, string>()
  private readonly blocked = new Map<string, HostUsageLimitCut>()
  private readonly woken = new Map<string, string>()
  private readonly waking = new Map<string, string>()

  constructor(private readonly deps: TrackerDeps) {}

  observe = (id: string, cut: HostUsageLimitCut | null): UsageLimitMailHoldVerdict => {
    const verdict = evaluateUsageLimitMailHold({ ...this.deps, id, cut, now: this.deps.now() })
    if (!cut) {
      // Keep released/blocked across transient null cuts caused by pending submissions.
      return verdict
    }
    if (verdict === 'released') {
      this.released.set(id, cut.turnItemId)
      this.blocked.delete(id)
    } else if (verdict === 'blocked') {
      this.blocked.set(id, cut)
      this.released.delete(id)
      this.woken.delete(id)
      this.waking.delete(id)
    } else {
      this.released.delete(id)
      this.blocked.delete(id)
      this.woken.delete(id)
      this.waking.delete(id)
    }
    return verdict
  }

  reconcile = (id: string, cut: HostUsageLimitCut | null): void => {
    if (this.observe(id, cut) !== 'released' || !cut) {
      return
    }
    const key = attemptIdentity(cut)
    if (this.woken.get(id) === key || this.waking.get(id) === key) {
      return
    }
    if (!this.deps.onReleased) {
      this.woken.set(id, key)
      return
    }
    this.waking.set(id, key)
    let pending: void | Promise<void>
    try {
      pending = this.deps.onReleased(id)
    } catch {
      if (this.waking.get(id) === key) {
        this.waking.delete(id)
      }
      return
    }
    if (pending !== undefined) {
      void Promise.resolve(pending).then(
        () => {
          if (this.waking.get(id) === key) {
            this.waking.delete(id)
            if (this.released.get(id) === cut.turnItemId) {
              this.woken.set(id, key)
            }
          }
        },
        () => {
          if (this.waking.get(id) === key) {
            this.waking.delete(id)
          }
        }
      )
      return
    }
    this.waking.delete(id)
    this.woken.set(id, key)
  }

  facts = (id: string): JournalUsageLimitMailHoldFacts => {
    const now = this.deps.now()
    const record = this.deps.host.store.getRecord(id)
    const autoContinueOff = this.deps.host.usageLimitAutoContinue?.isEnabled() === false
    const ephemeral = this.deps.host.ephemeralSession?.(id) === true
    const blockedCut = this.blocked.get(id)
    const blockedVerdict = blockedCut
      ? evaluateUsageLimitMailHold({ ...this.deps, id, cut: blockedCut, now })
      : null
    const releasedTurnItemId =
      this.released.get(id) ?? (blockedVerdict === 'released' ? blockedCut?.turnItemId : undefined)
    const blockedTurnItemId = blockedVerdict === 'blocked' ? blockedCut?.turnItemId : undefined
    return {
      now,
      ...(autoContinueOff ? { autoContinueOff: true as const } : {}),
      ...(ephemeral ? { ephemeral: true as const } : {}),
      ...(record?.usageLimitContinueCancel ? { cancel: record.usageLimitContinueCancel } : {}),
      ...(releasedTurnItemId ? { releasedTurnItemId } : {}),
      ...(blockedTurnItemId ? { blockedTurnItemId } : {})
    }
  }

  retain(shown: ReadonlySet<string>): void {
    for (const map of [this.released, this.blocked, this.woken, this.waking]) {
      for (const id of map.keys()) {
        if (!shown.has(id)) {
          map.delete(id)
        }
      }
    }
  }

  clear(): void {
    this.released.clear()
    this.blocked.clear()
    this.woken.clear()
    this.waking.clear()
  }
}
