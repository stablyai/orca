import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'

type Holds = Pick<
  UsageLimitAccountHolds,
  'withSwitchReset' | 'verdict' | 'bindingHolds' | 'attributionBinding' | 'attribute'
>
type AttributionHost = Parameters<Holds['attribute']>[1]

/** A Resume's view of a usage limit. Not held, `stillValid` says synchronously, at the write
 *  boundary, whether the exact account binding the decision used still holds: a binding a later
 *  sweep published, however valid, does not. */
export type UsageLimitResumeDecision = { held: true } | { held: false; stillValid: () => boolean }

export type UsageLimitResumeAuthority = {
  decide: (sessionId: string, cut: HostUsageLimitCut | null) => Promise<UsageLimitResumeDecision>
}

const HELD: UsageLimitResumeDecision = { held: true }
const NO_LIMIT: UsageLimitResumeDecision = { held: false, stillValid: () => true }

/** Held while the chat's account is unsettled after attribution (run first when the sweep has not
 *  attributed the chat, or its account, runtime or launch moved since), while the cut's Continue
 *  time (its reset, or the time an account move frees it) is known and ahead, or while a moved
 *  account has yet to show room. A genuinely unknown reset with a settled account holds nothing.
 *  The boundary is the reset itself, as Continue's. */
export async function usageLimitResumeDecision(
  holds: Holds,
  host: AttributionHost,
  id: string,
  read: HostUsageLimitCut | null,
  now: () => number
): Promise<UsageLimitResumeDecision> {
  if (!read) {
    return NO_LIMIT
  }
  if (!holds.bindingHolds(id, host, holds.attributionBinding(id))) {
    await holds.attribute(id, host, read, now())
  }
  const binding = holds.attributionBinding(id)
  if (!holds.bindingHolds(id, host, binding)) {
    return HELD
  }
  const stillValid = (): boolean =>
    holds.attributionBinding(id) === binding && holds.bindingHolds(id, host, binding)
  const cut = holds.withSwitchReset(id, read)
  if (cut.resetsAt === undefined || !Number.isFinite(cut.resetsAt)) {
    return { held: false, stillValid }
  }
  const at = now()
  const hold = holds.verdict(id, { ...cut, resetsAt: cut.resetsAt }, at)
  // A known reset still ahead holds even when the account's own reading named none, and a moved
  // account holds until it shows room, as Continue waits for both.
  return hold.awaitingRoom || at < hold.resetsAt ? HELD : { held: false, stillValid }
}

export function usageLimitResumeAuthority(
  holds: Holds,
  host: AttributionHost,
  now: () => number
): UsageLimitResumeAuthority {
  return { decide: (id, read) => usageLimitResumeDecision(holds, host, id, read, now) }
}
