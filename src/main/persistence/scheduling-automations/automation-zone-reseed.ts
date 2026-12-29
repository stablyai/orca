import type { ProfileLoadFindings } from '../loading-store/profile-loading/profile-load-findings'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { automationScheduleZone } from './automation-schedule-operations'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from '../../../shared/automations/scheduling/automation-schedule-occurrences'

/**
 * An automation read in a saved zone (a server's, or one its owner named) whose next run an older
 * Orca saved on the host clock, or one that follows this computer's clock, saved before the
 * computer changed zones: that run is not one of its occurrences. Re-seed it on the zone instead
 * of letting catch-up read it as a miss or a late run; no run is recorded.
 */
export function reseedOffZoneNextRuns(
  automations: readonly Automation[],
  authority: AutomationStorageAuthority,
  now = Date.now()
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
      // A run still ahead has to be the very next one: 3 PM fits a schedule for 9 AM and 3 PM, too.
      const occurrence =
        nextRunAt > now && !automation.once
          ? upcoming
          : latestAutomationOccurrenceAtOrBefore(rrule, dtstart, nextRunAt, timezone)
      if (occurrence === nextRunAt) {
        return automation
      }
      changed = true
      // An hour that passed here since the last save is still owed: catch-up runs or reports it.
      const reseeded =
        timezone === undefined && automation.updatedAt < now
          ? nextAutomationOccurrenceAfter(rrule, dtstart, automation.updatedAt, timezone)
          : upcoming
      return { ...automation, nextRunAt: reseeded }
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
