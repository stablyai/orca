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
 *  put forward or back. For an hour that it skips, one before that hour. */
function sameHourHere(time: number): number {
  const at = new Date(time)
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes()
  const here = new Date(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), 0, minutes)
  const skipped = here.getHours() * 60 + here.getMinutes() - minutes
  return here.getTime() - Math.max(0, skipped) * MINUTE_MS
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
      // The saved slot on this clock: unknown old zones from UTC-10 to UTC+13 all fit in this one day.
      const savedOffset = clocks[automation.id] ?? 10 * 60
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
      if (timezone !== undefined || clocks[automation.id] === undefined) {
        return { ...automation, nextRunAt: sameSlot }
      }
      // From its day's start: the clock it was saved on may have skipped the hour that the schedule names.
      const day = new Date(sameHourHere(nextRunAt - savedOffset * MINUTE_MS)).setHours(0, 0, 0, 0)
      const first = nextAutomationOccurrenceAfter(rrule, dtstart, day - 1)
      // With another run that day, the first one may have run already.
      const isOnly = nextAutomationOccurrenceAfter(rrule, dtstart, first) - first >= 20 * HOUR_MS
      return { ...automation, nextRunAt: isOnly ? first : sameSlot }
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
