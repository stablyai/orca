// When a bot's looks are: one decision the runner and every "Next look" share, from its Look around
// times read on the schedule's wall clock, starting one interval after its first conversation. A slot
// the host slept through is caught up until the next slot, the same day.
import { automationScheduleCalendar } from '../../shared/automations/scheduling/automation-schedule-calendar'
import type { BotLookAround } from '../../shared/bots/bot-look-around'
import {
  lookAroundIntervalMs,
  lookAroundTimes,
  lookAroundZone
} from '../../shared/bots/bot-look-around-times'
import { isCurrentSlot, latestLookSlot, nextLookSlot, slotsFrom } from './bot-look-around-slots'
import {
  ASLEEP_RETRY_AFTER_MS,
  type BotLookState,
  type LookAroundRun
} from './bot-look-around-state'
import { missedRun } from './bot-background-run-history'
import { usageLimitedUntil } from './bot-look-around-failures'

/** A Look now started this soon before a slot may stand in for it (and after it, at least). */
export const LOOK_RECENT_MS = 60 * 60 * 1000
/** `ends`: when the slot's catch-up ends. */
function takes(
  run: LookAroundRun,
  slot: number,
  ends: number,
  current: ReadonlySet<number>
): boolean {
  return run.scheduledFor !== undefined && current.has(run.scheduledFor)
    ? run.scheduledFor === slot
    : inLookNowWindow(run.startedAt, slot, ends)
}

/** A Look now started from LOOK_RECENT_MS before a slot until its catch-up ends (an hour after it at
 *  least) could stand in for it. */
function inLookNowWindow(startedAt: number, slot: number, ends: number): boolean {
  return startedAt >= slot - LOOK_RECENT_MS && startedAt <= Math.max(slot + LOOK_RECENT_MS, ends)
}

/** The one slot a Look now stands in for, never two: the overdue one (a slot at or before it whose
 *  window it started in, not taken by its own scheduled look or an earlier Look now; the latest, if
 *  several are), else the nearest slot after it whose window it started in. Slots 9:00 and 10:00: a
 *  Look now at 9:30 stands in for 9:00, and 10:00 still runs. Null when it started outside every
 *  window. Only slots from `allowedFrom` count: one from before Look around was on or armed was
 *  never owed, so a Look now just after turning it back on stands in for the next slot instead. A
 *  later slot's window never ends before an earlier one's, so the first overdue slot outside its
 *  window ends the search back. Two Look nows before the same slot both stand in for it; it is still
 *  one slot, named by the later of them. */
function lookNowSlot(
  setting: BotLookAround,
  startedAt: number,
  takenBefore: ReadonlySet<number>,
  allowedFrom: number
): number | null {
  // A window ends by the next day's start or an hour after its slot, so yesterday is far enough back.
  for (const slot of slotsFrom(setting, startedAt, -1, 1)) {
    if (slot > startedAt || takenBefore.has(slot)) {
      continue
    }
    if (slot < allowedFrom || !inLookNowWindow(startedAt, slot, catchUpEnds(setting, slot))) {
      break
    }
    return slot
  }
  const upcoming = nextLookSlot(setting, startedAt)
  return upcoming !== null &&
    upcoming >= allowedFrom &&
    inLookNowWindow(startedAt, upcoming, catchUpEnds(setting, upcoming))
    ? upcoming
    : null
}

/** The slots looks were scheduled for that the schedule still has; a look for any other slot (the
 *  owner moved its time) counts as a Look now. */
function currentSlots(setting: BotLookAround, runs: readonly LookAroundRun[]): Set<number> {
  return new Set(
    runs.flatMap((run) =>
      run.scheduledFor !== undefined && isCurrentSlot(setting, run.scheduledFor)
        ? [run.scheduledFor]
        : []
    )
  )
}

/** A slot is taken by its own scheduled look, or by the one Look now (any look without a slot, as
 *  older records' looks are) that stands in for it (see lookNowSlot), each Look now in the order
 *  they started. A scheduled look for another current slot never takes it, however late it started;
 *  one for a slot the schedule no longer has (the owner moved a time) counts as a Look now, so an
 *  edit can't start a second look minutes after the first. A look the host's sleep or a usage limit
 *  cut short never takes a slot. */
function slotTakers(
  setting: BotLookAround,
  runs: readonly LookAroundRun[],
  allowedFrom: number
): (slot: number) => LookAroundRun | undefined {
  const current = currentSlots(setting, runs)
  const ownSlot = (run: LookAroundRun): boolean =>
    run.scheduledFor !== undefined && current.has(run.scheduledFor)
  const taken = new Set(
    runs.flatMap((run) =>
      !missedRun(run) && run.scheduledFor !== undefined && ownSlot(run) ? [run.scheduledFor] : []
    )
  )
  const standsInFor = new Map<LookAroundRun, number>()
  for (const run of runs) {
    if (missedRun(run) || ownSlot(run)) {
      continue
    }
    const slot = lookNowSlot(setting, run.startedAt, taken, allowedFrom)
    if (slot !== null) {
      standsInFor.set(run, slot)
      taken.add(slot)
    }
  }
  return (slot) =>
    runs.findLast(
      (run) =>
        !missedRun(run) &&
        (ownSlot(run) ? run.scheduledFor === slot : standsInFor.get(run) === slot)
    )
}

/** When the slot may be tried again after a look the host's sleep or a usage limit cut short; 0
 *  when none did. Only waiting a little after each, so a host that keeps sleeping doesn't start one
 *  every tick. A cut look counts for the slots it would have taken (slotTakers): its own, or as a
 *  Look now, including one for a time the owner has since moved. */
function retryAt(setting: BotLookAround, runs: readonly LookAroundRun[], slot: number): number {
  const current = currentSlots(setting, runs)
  const ends = catchUpEnds(setting, slot)
  const cut = runs.findLast((run) => missedRun(run) && takes(run, slot, ends, current))
  return cut ? (cut.endedAt ?? cut.startedAt) + ASLEEP_RETRY_AFTER_MS : 0
}

/** Until when a slot due now may still start: the next slot, or the end of its day. */
function catchUpEnds(setting: BotLookAround, slot: number): number {
  const calendar = automationScheduleCalendar(lookAroundZone(setting))
  const dayEnds = calendar.addDays(calendar.startOfDay(slot), 1)
  const next = nextLookSlot(setting, slot)
  return next === null ? dayEnds : Math.min(next, dayEnds)
}

/** Whether a usage limit, and not the host, kept the slot from running: one was in force when its
 *  catch-up ended, as the runs ended by then tell. Then the runner gave the slot up to it. */
export function heldByUsageLimit(
  setting: BotLookAround,
  runs: readonly LookAroundRun[],
  slot: number
): boolean {
  const ends = catchUpEnds(setting, slot)
  return (
    usageLimitedUntil(runs.filter((run) => run.endedAt !== undefined && run.endedAt <= ends)) >=
    ends
  )
}

/** Slots before this are decided: run, or gone by. The latest slot today is still catching up;
 *  every slot before it, or before today, is over. */
export function decidedBefore(setting: BotLookAround, now: number): number {
  const today = automationScheduleCalendar(lookAroundZone(setting)).startOfDay(now)
  const latest = latestLookSlot(setting, now)
  return latest !== null && latest >= today ? latest : today
}

/** The latest slot whose catch-up ended with no look: one the next slot or the day's end passed.
 *  A newer due or completed look never hides it. */
function latestExpiredUntakenSlot(
  setting: BotLookAround,
  state: BotLookState,
  now: number,
  allowedFrom: number,
  taken: (slot: number) => LookAroundRun | undefined
): number | undefined {
  const before = decidedBefore(setting, now)
  const oldest = state.runs[0]
  // Trimmed runs no longer tell whether an older slot was taken.
  const knownFrom =
    state.pastSessionIds?.length && oldest
      ? Math.max(allowedFrom, oldest.scheduledFor ?? oldest.startedAt)
      : allowedFrom
  for (const slot of slotsFrom(setting, before, -1)) {
    if (slot >= before) {
      continue
    }
    if (slot < knownFrom) {
      break
    }
    if (!taken(slot)) {
      return slot
    }
  }
  return undefined
}

function firstAllowedAt(setting: BotLookAround, armedAt: number): number {
  return armedAt + lookAroundIntervalMs(setting)
}

export type LookDecision = {
  /** The slot to start now; null when none is. */
  due: number | null
  /** "Next look": the due slot while it waits to start, else the next slot that will run. */
  next?: {
    at: number
    /** Owed now: it starts once the host is in full wake, by `until`. */
    due?: true
    until?: number
    /** A slot before `at` that a Look now stands in for. */
    skipped?: { at: number; lookedAt: number }
  }
  /** The latest slot that passed without a look, past its grace. */
  missedAt?: number
}

/** Whether a look is due, when the next one is, and which slot went by without one. Undefined
 *  `next` before the first conversation. */
export function lookAroundDecision(
  setting: BotLookAround,
  state: BotLookState,
  now: number,
  /** The bot agent's selected saved account (see `usageLimitedUntil`). */
  selectedAccount?: string
): LookDecision {
  if (state.armedAt === undefined || lookAroundTimes(setting).length === 0) {
    return { due: null }
  }
  // Turned on later: a slot from before it is never caught up.
  const allowedFrom = Math.max(firstAllowedAt(setting, state.armedAt), setting.since ?? 0)
  const taken = slotTakers(setting, state.runs, allowedFrom)
  const latest = latestLookSlot(setting, now)
  const calendar = automationScheduleCalendar(lookAroundZone(setting))
  const owedSlot =
    latest !== null && latest >= allowedFrom && latest >= calendar.startOfDay(now) && !taken(latest)
      ? latest
      : null
  // No scheduled look starts before the reset of a usage limit that ended the last one.
  const limitedUntil = usageLimitedUntil(state.runs, selectedAccount)
  const startsAt = Math.max(
    limitedUntil,
    owedSlot !== null ? retryAt(setting, state.runs, owedSlot) : 0
  )
  const ends = owedSlot !== null ? catchUpEnds(setting, owedSlot) : 0
  // A hold past catch-up gives the owed slot up to the next slot.
  const owed = owedSlot !== null && startsAt < ends ? owedSlot : null
  const due = owed !== null && now >= startsAt ? owed : null
  const missedAt = latestExpiredUntakenSlot(setting, state, now, allowedFrom, taken)
  if (owed !== null) {
    return {
      due,
      next: startsAt > now ? { at: startsAt } : { at: owed, due: true, until: ends },
      ...(missedAt !== undefined ? { missedAt } : {})
    }
  }
  let after = Math.max(now, allowedFrom - 1)
  // A slot a usage limit holds starts at its reset, or once a cut try's retry waits, if its catch-up
  // hasn't ended by then, as `owed` above lets it; until then Next look names that, not the slot after.
  const heldSlot = limitedUntil > after ? latestLookSlot(setting, limitedUntil) : null
  const heldStarts =
    heldSlot !== null ? Math.max(limitedUntil, retryAt(setting, state.runs, heldSlot)) : 0
  if (
    heldSlot !== null &&
    heldSlot > after &&
    catchUpEnds(setting, heldSlot) > heldStarts &&
    !taken(heldSlot)
  ) {
    return { due, next: { at: heldStarts }, ...(missedAt ? { missedAt } : {}) }
  }
  after = Math.max(after, limitedUntil)
  let skipped: NonNullable<LookDecision['next']>['skipped']
  // A Look now takes at most one slot (lookNowSlot), so this skips one per look; the cap is a backstop.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const at = nextLookSlot(setting, after)
    if (at === null) {
      break
    }
    const run = taken(at)
    if (!run) {
      // A try cut short just before it holds it to its retry, as `due` does; one whose retry comes
      // after its catch-up ends never runs, so Next look is a later slot.
      const starts = Math.max(at, retryAt(setting, state.runs, at))
      if (starts >= catchUpEnds(setting, at)) {
        after = at
        continue
      }
      return {
        due,
        next: { at: starts, ...(skipped ? { skipped } : {}) },
        ...(missedAt ? { missedAt } : {})
      }
    }
    skipped = { at, lookedAt: run.startedAt }
    after = at
  }
  return { due, ...(missedAt ? { missedAt } : {}) }
}

/** The slot due now, or null: before its first interval or turned on, already taken, waiting out a
 *  retry, or from before the next slot or today. */
export function lookAroundDueAt(
  setting: BotLookAround,
  state: BotLookState,
  now: number,
  selectedAccount?: string
): number | null {
  return lookAroundDecision(setting, state, now, selectedAccount).due
}
