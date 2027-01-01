import { useMemo } from 'react'
import type {
  PerforceEntry,
  PerforceStatusResult
} from '../../../../../shared/perforce/perforce-types'
import {
  perforceSectionOrder,
  type PerforceGroupOrder
} from '../../../../../shared/perforce/perforce-settings'

export function rowKey(entry: PerforceEntry): string {
  return `${entry.group}:${entry.path}`
}

/**
 * Splits status entries into the panel's sections, plus the row order used for shift-click ranges:
 * the rendered order, without the rows of collapsed changelists.
 */
export function usePerforceGroups(
  status: PerforceStatusResult | null,
  groupOrder: PerforceGroupOrder,
  collapsedChangelists: ReadonlySet<number>
) {
  const groups = useMemo(() => {
    const entries = status?.entries ?? []
    const opened = entries.filter((entry) => entry.group === 'opened')
    const outside = status?.openedOutside ?? []
    return {
      defaultList: opened.filter((entry) => entry.changelist === 'default'),
      defaultOutside: outside.filter((file) => file.changelist === 'default'),
      numbered: (status?.changelists ?? []).map((changelist) => ({
        changelist,
        files: opened.filter((entry) => entry.changelist === changelist.id),
        outside: outside.filter((file) => file.changelist === changelist.id)
      })),
      modified: entries.filter((entry) => entry.group === 'modified'),
      fresh: entries.filter((entry) => entry.group === 'new')
    }
  }, [status])

  const orderedKeys = useMemo(() => {
    const rows = {
      default: groups.defaultList,
      numbered: groups.numbered.flatMap(({ changelist, files }) =>
        collapsedChangelists.has(changelist.id) ? [] : files
      ),
      modified: groups.modified,
      new: groups.fresh
    }
    return perforceSectionOrder(groupOrder).flatMap((section) => rows[section].map(rowKey))
  }, [groups, groupOrder, collapsedChangelists])
  return { groups, orderedKeys }
}
