import { useThreadOrder } from './use-thread-order'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { DoneHeader, ThreadGroupHeader } from './ThreadCard'
import { buildGroupedThreadRows, type ThreadListRow } from './thread-groups'
import type { SidebarThread } from './thread-history'
import type { ThreadGroupBy } from '#shared/settings/thread-row-display'
import { cn } from '@/lib/class-names'

const DONE_HEADER_HEIGHT_PX = 36 // h-7 plus pt-2
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set()
const threadKey = (thread: SidebarThread | string) =>
  typeof thread === 'string' ? thread : thread.paneKey
const groupedRowKey = (row: ThreadListRow) => row.key

export function ThreadList({
  threads,
  doneThreads,
  closed,
  selectedKey,
  groupBy = 'none',
  collapsedGroups = EMPTY_COLLAPSED,
  onToggleGroup,
  renderRow,
  listRef
}: {
  threads: readonly SidebarThread[]
  doneThreads: readonly SidebarThread[]
  closed?: { threads: readonly SidebarThread[]; doneThreads: readonly SidebarThread[] }
  selectedKey?: string
  groupBy?: ThreadGroupBy
  collapsedGroups?: ReadonlySet<string>
  onToggleGroup?: (collapseKey: string) => void
  renderRow: (thread: SidebarThread) => ReactNode
  listRef?: Ref<HTMLDivElement>
}) {
  const t = useTranslate()
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const ref = useComposedRefs(setScroller, listRef)
  const active = useRef<HTMLDivElement>(null)
  const pendingHeaderFocus = useRef<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const savedTop = useRef<number | null>(null)
  const count = doneThreads.length + (closed?.doneThreads.length ?? 0)
  const hasDone = count > 0
  const { rows: openRows, current: openCurrent } = useThreadOrder(threads, closed?.threads)
  const doneOrder = useThreadOrder(
    expanded ? doneThreads : [],
    expanded ? closed?.doneThreads : undefined
  )
  const homeLabel = t('threads.home', 'Home')
  const fallbackLabel = t('threads.unknownWorkspace', 'Other')
  const groupedRows = useMemo(
    () =>
      groupBy === 'none'
        ? null
        : buildGroupedThreadRows({
            orderedRows: openRows,
            current: openCurrent,
            groupBy,
            collapsedGroups,
            selectedKey,
            labels: { home: homeLabel, fallback: fallbackLabel }
          }),
    [openRows, openCurrent, groupBy, collapsedGroups, selectedKey, homeLabel, fallbackLabel]
  )
  useLayoutEffect(() => {
    const key = pendingHeaderFocus.current
    if (!key) {
      return
    }
    pendingHeaderFocus.current = null
    if (document.activeElement !== document.body) {
      return
    }
    for (const button of active.current?.querySelectorAll<HTMLButtonElement>(
      '[data-thread-group-header]'
    ) ?? []) {
      if (button.dataset.threadGroupHeader === key) {
        button.focus()
        break
      }
    }
  }, [groupedRows])
  if (!hasDone && expanded) {
    setExpanded(false)
  }
  useLayoutEffect(() => {
    if (!scroller || !active.current) {
      return
    }
    if (expanded && hasDone) {
      scroller.scrollTo({ top: active.current.offsetHeight })
    } else if (savedTop.current !== null) {
      scroller.scrollTo({ top: savedTop.current })
      savedTop.current = null
    }
  }, [expanded, hasDone, scroller])

  const flatList = ({ rows, current }: ReturnType<typeof useThreadOrder>, done = false) => (
    <VirtualizedList
      rows={rows}
      getRowKey={threadKey}
      activeRowKey={selectedKey}
      revealActiveRowOnKeyChangeOnly
      scrollElement={scroller}
      scrollPaddingStart={done ? DONE_HEADER_HEIGHT_PX : 0}
      scrollPaddingEnd={done ? 0 : DONE_HEADER_HEIGHT_PX}
      estimateRowHeightPx={50}
      renderRow={(row) => {
        const thread = typeof row === 'string' ? current.get(row) : row
        return thread ? renderRow(thread) : null
      }}
    />
  )

  const openList = groupedRows ? (
    <VirtualizedList
      rows={groupedRows}
      getRowKey={groupedRowKey}
      activeRowKey={selectedKey}
      revealActiveRowOnKeyChangeOnly
      scrollElement={scroller}
      scrollPaddingStart={0}
      scrollPaddingEnd={DONE_HEADER_HEIGHT_PX}
      estimateRowHeightPx={44}
      renderRow={(row) => {
        if (row.kind === 'group-header') {
          return (
            <ThreadGroupHeader
              key={row.key}
              group={row.group}
              collapseKey={row.collapseKey}
              count={row.count}
              collapsed={row.collapsed}
              containsSelected={row.containsSelected}
              first={row.first}
              onToggle={(button) => {
                if (document.activeElement === button) {
                  pendingHeaderFocus.current = row.collapseKey
                }
                onToggleGroup?.(row.collapseKey)
              }}
            />
          )
        }
        const thread = typeof row.entry === 'string' ? openCurrent.get(row.entry) : row.entry
        return thread ? renderRow(thread) : null
      }}
    />
  ) : (
    flatList({ rows: openRows, current: openCurrent })
  )

  return (
    <div ref={ref} className="worktree-sidebar-scrollbar min-h-0 scroll-py-9 overflow-y-auto pl-1">
      <div ref={active}>{openList}</div>
      <div
        className={cn(
          'sticky top-0 bottom-0 z-10 pt-2',
          expanded && hasDone
            ? 'bg-worktree-sidebar'
            : 'bg-linear-to-b from-transparent to-worktree-sidebar to-[0.5rem]'
        )}
      >
        <DoneHeader
          count={count}
          expanded={expanded && hasDone}
          onToggle={() => {
            if (!expanded) {
              savedTop.current = scroller?.scrollTop ?? 0
            }
            setExpanded(!expanded)
          }}
        />
      </div>
      {expanded && hasDone && flatList(doneOrder, true)}
    </div>
  )
}
