import type { ProfileLoadFindings } from '../loading-store/profile-loading/profile-load-findings'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { automationScheduleZone } from './automation-schedule-operations'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from '#shared/automations/scheduling/automation-schedule-occurrences'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** The moment when this computer's clock shows what a clock at UTC shows at `time`, also on the day it is
 *  put forward or back. */
function sameHourHere(time: number): number {
  const at = new Date(time)
  return new Date(
    at.getUTCFullYear(),
    at.getUTCMonth(),
    at.getUTCDate(),
    at.getUTCHours(),
    at.getUTCMinutes()
  ).getTime()
}

/** The next run here of an automation that came from another computer. `saved`: what the clock there showed,
 *  as at UTC. It keeps its day, and with several runs that day its hour: an earlier one ran there already. */
function arrivedSlot({ rrule, dtstart }: Automation, saved: number): number {
  const at = new Date(saved)
  const dayFrom = (days: number) =>
    new Date(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + days).getTime()
  const first = nextAutomationOccurrenceAfter(rrule, dtstart, dayFrom(0) - 1)
  const isOnly = nextAutomationOccurrenceAfter(rrule, dtstart, first) >= dayFrom(1)
  // At or before: where the clock there skipped the run's hour, it was saved for an hour later.
  const same = isOnly
    ? null
    : latestAutomationOccurrenceAtOrBefore(rrule, dtstart, sameHourHere(saved))
  return same !== null && same >= dayFrom(0) ? same : first
}

/**
 * An automation read in a saved zone (a server's, or one its owner named) whose next run an older
 * Orca saved on the host clock, or one that follows this computer's clock, saved before the
 * computer changed zones: that run is not one of its occurrences. Re-seed it on the zone instead
 * of letting catch-up read it as a miss or a late run. On this computer's clock the run keeps its
 * day, so one whose hour already passed here is catch-up's to run or report.
 */
export function reseedOffZoneNextRuns(
  automations: readonly Automation[],
  authority: AutomationStorageAuthority,
  now = Date.now(),
  /** By automation, the offset from UTC in minutes of the clock it was saved on, where it is known. */
  clocks: Readonly<Record<string, number>> = {}
): { automations: Automation[]; changed: boolean } {
  let changed = false
  const next = automations.map((automation) => {
    const { rrule, dtstart, nextRunAt } = automation
    const timezone = automationScheduleZone(automation, authority)
    // On the host's own clock (a desktop's default zone) only a run still ahead can be off: the
    // computer was in another zone. Catch-up settles a past one; a wait keeps its exact time.
    if (timezone === undefined && (automation.once || nextRunAt <= now)) {
      return automation
    }
    try {
      const upcoming = nextAutomationOccurrenceAfter(rrule, dtstart, now, timezone)
      // On this computer's clock it has to be the very next one: 3 PM fits a schedule for 9 AM and 3 PM, too.
      const occurrence =
        timezone === undefined
          ? upcoming
          : latestAutomationOccurrenceAtOrBefore(rrule, dtstart, nextRunAt, timezone)
      if (occurrence === nextRunAt) {
        return automation
      }
      const savedOn = clocks[automation.id]
      if (timezone === undefined && savedOn !== undefined) {
        const slot = arrivedSlot(automation, nextRunAt - savedOn * MINUTE_MS)
        changed ||= slot !== nextRunAt
        return { ...automation, nextRunAt: slot }
      }
      // The saved slot on this clock: unknown old zones from UTC-10 to UTC+13 all fit in this one day.
      const savedOffset = 10 * 60
      const sameSlot =
        timezone === undefined
          ? nextAutomationOccurrenceAfter(
              rrule,
              dtstart,
              sameHourHere(nextRunAt - savedOffset * MINUTE_MS) - 1
            )
          : upcoming
      // With several runs a day the saved one can't be told apart: it keeps its time.
      const severalADay =
        timezone === undefined &&
        nextAutomationOccurrenceAfter(rrule, dtstart, sameSlot) - sameSlot < 20 * HOUR_MS
      if (severalADay || sameSlot === nextRunAt) {
        return automation
      }
      changed = true
      return { ...automation, nextRunAt: sameSlot }
    } catch {
      // A schedule with no readable next run is the dispatcher's to report, as before.
      return automation
    }
  })
  return { automations: changed ? next : [...automations], changed }
}

/** A loaded state with its off-zone next runs re-seeded; a moved run marks the load for saving. */
export function reseedLoadedAutomationZones<T extends { automations?: Automation[] }>(
  state: T,
  runtime: {
    storageAuthority: AutomationStorageAuthority
    load: Pick<ProfileLoadFindings, 'requestSave'>
  }
): T {
  const reseed = reseedOffZoneNextRuns(state.automations ?? [], runtime.storageAuthority)
  if (!reseed.changed) {
    return state
  }
  runtime.load.requestSave()
  return { ...state, automations: reseed.automations }
}
