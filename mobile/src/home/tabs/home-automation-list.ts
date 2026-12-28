import { hasAutomationSchedule } from '../../../../src/shared/automation-event-triggers'
import type { MobileAutomationRow } from '../../automations/automation-reply-schema'
import { automationDueAt } from '../../automations/automation-next-run-label'

export type HomeAutomationGroup = 'attention' | 'active' | 'paused' | 'done'
export type HomeAutomationKind = 'all' | 'repeating' | 'once' | 'events'
export const HOME_AUTOMATION_KINDS: readonly HomeAutomationKind[] = [
  'all',
  'repeating',
  'once',
  'events'
]

export type HomeAutomationListItem =
  | { kind: 'heading'; key: string; group: HomeAutomationGroup; count: number; first: boolean }
  | {
      kind: 'row'
      key: string
      row: MobileAutomationRow
      group: HomeAutomationGroup
      first: boolean
      last: boolean
    }

// The desktop list's Needs attention: the last run failed or couldn't start without help.
const ATTENTION_RUN_STATUSES: ReadonlySet<string> = new Set([
  'dispatch_failed',
  'skipped_needs_interactive_auth',
  'skipped_unavailable'
])
const GROUP_ORDER: readonly HomeAutomationGroup[] = ['attention', 'active', 'paused', 'done']

/** Paused by the host's saved value, so a row moves only once its switch is saved. A one-time
 *  wait is Done once its run fired, or completed after its time. A manual run before then, or a
 *  refused, missed or failed one, leaves the wait armed. */
export function homeAutomationGroup(row: MobileAutomationRow, now: number): HomeAutomationGroup {
  const status = row.item.usageSummary?.lastRunStatus
  const due = automationDueAt(row.automation)
  const spent = row.fired === true || (status === 'completed' && !(due !== undefined && due > now))
  if (row.automation.once !== undefined && spent) {
    return 'done'
  }
  if (!row.automation.enabled) {
    return 'paused'
  }
  return row.item.selector.kind === 'orphan' ||
    (status != null && ATTENTION_RUN_STATUSES.has(status))
    ? 'attention'
    : 'active'
}

function matchesKind(row: MobileAutomationRow, kind: HomeAutomationKind): boolean {
  const { automation } = row
  switch (kind) {
    case 'all':
      return true
    case 'repeating':
      return hasAutomationSchedule(automation) && automation.once === undefined
    case 'once':
      return automation.once !== undefined
    case 'events':
      return !hasAutomationSchedule(automation) && automation.once === undefined
  }
}

/**
 * Needs attention, Active, Paused and Done. Done stays folded to its heading unless open; a search
 * opens every group so no match hides.
 */
export function buildHomeAutomationList(
  rows: readonly MobileAutomationRow[],
  view: {
    query: string
    kind: HomeAutomationKind
    doneOpen: boolean
    now: number
    projectName: (automation: MobileAutomationRow['automation']) => string | undefined
  }
): HomeAutomationListItem[] {
  const query = view.query.trim().toLocaleLowerCase()
  const groups = new Map<HomeAutomationGroup, MobileAutomationRow[]>(
    GROUP_ORDER.map((group) => [group, []])
  )
  for (const row of rows) {
    if (!matchesKind(row, view.kind)) {
      continue
    }
    if (
      query &&
      !row.automation.name.toLocaleLowerCase().includes(query) &&
      !(view.projectName(row.automation) ?? '').toLocaleLowerCase().includes(query)
    ) {
      continue
    }
    groups.get(homeAutomationGroup(row, view.now))!.push(row)
  }
  const items: HomeAutomationListItem[] = []
  for (const group of GROUP_ORDER) {
    const members = groups.get(group)!
    if (members.length === 0) {
      continue
    }
    items.push({
      kind: 'heading',
      key: `heading:${group}`,
      group,
      count: members.length,
      first: items.length === 0
    })
    if (group === 'done' && !view.doneOpen && !query) {
      continue
    }
    // Soonest first where there is a next run; Paused and Done have none, so by name.
    const due = new Map(
      members.map((row) => [
        row,
        group === 'paused' || group === 'done' ? undefined : automationDueAt(row.automation)
      ])
    )
    members.sort(
      (a, b) =>
        (due.get(a) ?? Infinity) - (due.get(b) ?? Infinity) ||
        a.automation.name.localeCompare(b.automation.name)
    )
    members.forEach((row, index) =>
      items.push({
        kind: 'row',
        key: row.automation.id,
        row,
        group,
        first: index === 0,
        last: index === members.length - 1
      })
    )
  }
  return items
}
