// Serializable host facts that let journal pause derivation release never-lifting usage-limit mail holds (#73499).

export const USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS = 60 * 60_000

export type UsageLimitContinueCancelFact = {
  turnItemId: string
  resetsAt: number
}

export type JournalUsageLimitMailHoldFacts = {
  now: number
  autoContinueOff?: true
  ephemeral?: true
  cancel?: UsageLimitContinueCancelFact
  releasedTurnItemId?: string
  blockedTurnItemId?: string
}

export type JournalUsageLimitCutForMailHold = {
  turnItemId: string
  resetsAt?: number
  turnEndedAt?: number
  chain: number
  resetFromSwitch?: true
  signedOut?: unknown
  switchOnly?: boolean
}

export function cancelsUsageLimitCutFact(
  cancel: UsageLimitContinueCancelFact | undefined,
  cut: Pick<JournalUsageLimitCutForMailHold, 'turnItemId' | 'resetsAt' | 'resetFromSwitch'>
): boolean {
  return (
    cancel?.turnItemId === cut.turnItemId &&
    (cut.resetFromSwitch === true || cut.resetsAt === undefined || cancel.resetsAt === cut.resetsAt)
  )
}

/** True when no automatic continue will lift `cut` and the usage-limit window is no longer blocking. */
export function usageLimitCutMailHoldReleased(
  cut: JournalUsageLimitCutForMailHold,
  facts: JournalUsageLimitMailHoldFacts | null | undefined,
  chainLimit: number
): boolean {
  if (
    !facts ||
    Boolean(cut.signedOut) ||
    cut.switchOnly === true ||
    facts.blockedTurnItemId === cut.turnItemId
  ) {
    return false
  }
  if (facts.releasedTurnItemId === cut.turnItemId) {
    return true
  }
  const neverLifting =
    cancelsUsageLimitCutFact(facts.cancel, cut) ||
    facts.autoContinueOff === true ||
    facts.ephemeral === true ||
    cut.chain >= chainLimit
  if (!neverLifting) {
    return false
  }
  if (cut.resetsAt !== undefined) {
    return facts.now >= cut.resetsAt
  }
  return (
    cut.turnEndedAt !== undefined &&
    facts.now - cut.turnEndedAt >= USAGE_LIMIT_UNKNOWN_RESET_HOLD_MS
  )
}

/** Excludes `now` so queue publication memos only invalidate when hold state itself changes. */
export function usageLimitMailHoldMemoKey(
  facts: JournalUsageLimitMailHoldFacts | null | undefined
): string {
  return facts
    ? JSON.stringify([
        facts.autoContinueOff ?? false,
        facts.ephemeral ?? false,
        facts.cancel ?? null,
        facts.releasedTurnItemId ?? null,
        facts.blockedTurnItemId ?? null
      ])
    : ''
}
