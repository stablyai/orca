import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  switchFreeIdentity as attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type {
  UsageLimitContinueSendCut as Cut,
  UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'

export async function runUsageLimitContinueSweep(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, Attempt>
  candidates: Iterable<string>
  scopedIds?: ReadonlySet<string>
  sendsPerPass: number
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  noteLimitedCut: (id: string, read: HostUsageLimitCut | null) => void
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
  eligible: (id: string, cut: HostUsageLimitCut) => cut is Cut
  publishScheduled: () => Promise<void>
  send: (id: string, cut: Cut) => Promise<void>
  /** The pass's bot fallback switches, run after the account moves and before the publish. */
  botFallback?: (input: { deferred: boolean }) => Promise<ReadonlySet<string>>
}): Promise<boolean> {
  const {
    deps,
    holds,
    cold,
    attempts,
    candidates,
    scopedIds,
    sendsPerPass,
    activeCut,
    noteLimitedCut,
    continuable,
    eligible,
    publishScheduled,
    send,
    botFallback
  } = args
  holds.beginPass(deps.now())
  const automatic = deps.accountSwitch?.begin(
    (id, cut) => holds.withSwitchReset(id, cut).resetFromSwitch === true,
    scopedIds
  )
  const due: { id: string; cut: Cut; at: number }[] = []
  for (const id of candidates) {
    if (!deps.sessions.has(id) && !cold.has(id)) {
      continue
    }
    const rawRead = await cold.readForSweep(id)
    const read = rawRead === 'unreadable' ? rawRead : activeCut(id, rawRead)
    if (read === 'unreadable') {
      continue
    }
    await deps.accountSwitch?.releaseSwitchedExcept(id, read)
    if (read) {
      if (!deps.accountSwitch?.wasSwitched(id, read)) {
        automatic?.collect(id, read)
      }
      await holds.attribute(id, deps.host, read, deps.now())
    }
    noteLimitedCut(id, read?.signedOut ? null : read)
    const cut = read && holds.withSwitchReset(id, read)
    if (!cut || attempts.get(id)?.identity !== attemptIdentity(cut)) {
      attempts.delete(id)
    }
    const attempt = attempts.get(id)
    if (!cut || !continuable(id, cut) || attempt?.unconfirmed || (attempt?.count ?? 0) >= 5) {
      if (read && deps.accountSwitch?.isSwitchedPending(id, read)) {
        await deps.accountSwitch.releaseSwitched(id, read)
      }
      continue
    }
    holds.askForRelaunchRoom(id, cut, deps.now())
    if (!eligible(id, cut)) {
      if (read && deps.accountSwitch?.isSwitchedPending(id, read)) {
        await deps.accountSwitch.releaseSwitched(id, read)
      }
      continue
    }
    const retryAt =
      attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0
    const now = deps.now()
    if (holds.ready(id, cut, now, retryAt)) {
      due.push({ id, cut, at: attempt?.at ?? 0 })
    } else if (now >= retryAt && read && deps.accountSwitch?.isSwitchedPending(id, read)) {
      await deps.accountSwitch.releaseSwitched(id, read)
    }
  }
  const movedAny = (await automatic?.apply()) === true
  const switched = (await botFallback?.({ deferred: movedAny })) ?? new Set<string>()
  if (scopedIds) {
    for (const id of scopedIds) {
      if (deps.sessions.has(id)) {
        deps.publish(id)
      }
    }
  } else {
    await publishScheduled()
  }
  due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
  for (const next of due
    .filter((entry) => !switched.has(entry.id))
    .slice(0, Math.max(0, sendsPerPass - switched.size))) {
    await send(next.id, next.cut)
  }
  return movedAny
}
