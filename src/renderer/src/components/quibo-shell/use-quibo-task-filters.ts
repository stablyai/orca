import { useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  computeStatusChips,
  computeTabCounts,
  filterByViewTab,
  groupTasksByStatus,
  sortTasks
} from '../task-page/split-list/task-split-list-model'
import type {
  NormalizedTaskItem,
  TaskSortColumn,
  TaskSortDirection,
  TaskViewTab
} from '../task-page/split-list/types'
import type { QuiboTaskLayout } from './use-quibo-task-layout'

const ALL_STATUSES = '__all__'
/** Collapses like a status, and no status is called this. */
export const INTERNAL_GROUP = '__internal__'

function matchesQuery(item: NormalizedTaskItem, query: string): boolean {
  return (
    item.title.toLowerCase().includes(query) ||
    (item.status ?? '').toLowerCase().includes(query) ||
    item.assignees.some((assignee) => assignee.toLowerCase().includes(query))
  )
}

/** The tabs, status chips, search, sorting and groups, which the list and the board share. */
export function useQuiboTaskFilters(
  items: readonly NormalizedTaskItem[],
  query: string,
  layout: QuiboTaskLayout,
  isInternal: (id: string) => boolean
) {
  const t = useTranslate()
  const [tab, setTab] = useState<TaskViewTab>('all')
  const [chosenStatus, setStatus] = useState(ALL_STATUSES)
  const [grouped, setGrouped] = useState(true)
  const [compact, setCompact] = useState(false)
  const [sort, setSort] = useState<{ column: TaskSortColumn; direction: TaskSortDirection }>({
    column: 'edited',
    direction: 'desc'
  })
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())

  const tabCounts = useMemo(() => computeTabCounts(items), [items])
  const inTab = useMemo(() => filterByViewTab(items, tab), [items, tab])
  const statusChips = useMemo(
    () => computeStatusChips(inTab, t('auto.components.TaskPage.splitTabAll', 'All')),
    [inTab, t]
  )
  const status = statusChips.some(({ key }) => key === chosenStatus) ? chosenStatus : ALL_STATUSES

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const shown = inTab.filter(
      (item) =>
        (status === ALL_STATUSES || (item.status?.trim() || 'No status') === status) &&
        (!needle || matchesQuery(item, needle))
    )
    return sortTasks(shown, sort.column, sort.direction)
  }, [inTab, status, query, sort])

  const board = layout === 'board'
  const [internal, others] = useMemo(
    () => [visible.filter(({ id }) => isInternal(id)), visible.filter(({ id }) => !isInternal(id))],
    [visible, isInternal]
  )
  const groups = useMemo(
    () => (board || grouped ? groupTasksByStatus(others) : null),
    [board, grouped, others]
  )
  /** The rows on screen, in the order the arrow keys follow. */
  const orderedIds = useMemo(
    () =>
      [
        ...(!board && collapsed.has(INTERNAL_GROUP) ? [] : internal),
        ...(groups
          ? groups.flatMap((group) => (!board && collapsed.has(group.status) ? [] : group.items))
          : others)
      ].map(({ id }) => id),
    [groups, board, collapsed, internal, others]
  )

  return {
    tab,
    setTab,
    tabCounts,
    statusChips,
    status,
    setStatus,
    grouped,
    toggleGrouped: () => setGrouped((on) => !on),
    compact,
    toggleCompact: () => setCompact((on) => !on),
    sort,
    sortBy: (column: TaskSortColumn) =>
      setSort((last) => ({
        column,
        direction:
          last.column === column
            ? last.direction === 'asc'
              ? 'desc'
              : 'asc'
            : column === 'edited' || column === 'priority'
              ? 'desc'
              : 'asc'
      })),
    collapsed,
    toggleGroup: (group: string) =>
      setCollapsed((last) => {
        const next = new Set(last)
        if (!next.delete(group)) {
          next.add(group)
        }
        return next
      }),
    visible,
    /** The internal tickets on screen, and the rest when nothing groups them. */
    internal,
    others,
    groups,
    orderedIds
  }
}

export type QuiboTaskFilters = ReturnType<typeof useQuiboTaskFilters>
