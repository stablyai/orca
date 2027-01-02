import type { Automation } from '#shared/automations/automation-definition'
import { automationCanonicalDefinition } from '#shared/automations/launch/automation-launch-setup'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationDefinitionOperations } from './automation-definition-operations'
import { reseedOffZoneNextRuns } from './automation-zone-reseed'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { automationScheduleZone } from './automation-schedule-operations'
import { automationScheduleCalendar } from '#shared/automations/scheduling/automation-schedule-calendar'

/** By automation, its next run's offset from UTC on the clock it is read on here, in minutes. */
export const automationClocks = (
  automations: readonly Automation[],
  authority: AutomationStorageAuthority
): Record<string, number> =>
  Object.fromEntries(
    automations.map((each) => [
      each.id,
      -automationScheduleCalendar(automationScheduleZone(each, authority)).offsetMinutes(
        each.nextRunAt
      )
    ])
  )

/** Keeps a moved bot's automations and their history under their own ids, in place of an earlier copy. One
 *  that came due on the way stays due. */
export function putMovedAutomations(
  operations: AutomationDefinitionOperations,
  automations: readonly Automation[],
  runs: readonly AutomationRun[],
  /** By automation, its next run's offset from UTC on the clock it was saved on, in minutes. */
  clocks: Readonly<Record<string, number>>
): void {
  const { state, storageAuthority } = operations
  const ids = new Set(automations.map(({ id }) => id))
  const now = Date.now()
  const incoming = automations.map(automationCanonicalDefinition)
  const isDue = ({ nextRunAt }: Automation) => nextRunAt <= now
  state.automations = [
    ...(state.automations ?? []).filter(({ id }) => !ids.has(id)),
    ...incoming.filter(isDue),
    ...reseedOffZoneNextRuns(
      incoming.filter((each) => !isDue(each)),
      storageAuthority,
      now,
      clocks
    ).automations
  ]
  const previous = state.automationRuns ?? []
  const others = previous.filter(({ automationId }) => !ids.has(automationId))
  state.automationRuns = [...others, ...runs]
  operations.recordAutomationRunsDelta?.(
    others.length === previous.length ? { appends: runs } : null,
    previous,
    state.automationRuns
  )
  operations.flush()
}
