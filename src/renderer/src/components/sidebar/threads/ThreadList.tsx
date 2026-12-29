import { useThreadOrder } from './use-thread-order'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject
} from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { VIRTUALIZED_LIST_MIN_ROWS, VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { DoneHeader, ThreadGroupHeader } from './ThreadCard'
import { buildGroupedThreadRows, type ThreadListRow } from './thread-groups'
import type { SidebarThread } from './thread-history'
import type { ThreadGroupBy } from '#shared/settings/thread-row-display'
import { cn } from '@/lib/class-names'

const DONE_HEADER_HEIGHT_PX = 36 // h-7 plus pt-2
const GROUP_HEADER_HEIGHT_PX = 34 // h-7 plus pt-1.5
const EMPTY_COLLAPSED: ReadonlySet<string> = new Set()
const threadKey = (thread: SidebarThread | string) =>
  typeof thread === 'string' ? thread : thread.paneKey
const groupedRowKey = (row: ThreadListRow) => row.key

function useThreadGroupHeaderFocus(
  activeRef: RefObject<HTMLDivElement | null>,
  groupedRows: readonly ThreadListRow[] | null
) {
  const pendingHeaderFocus = useRef<string | null>(null)
  const cancelPendingRef = useRef<(() => void) | null>(null)

  const clearPending = useCallback(() => {
    pendingHeaderFocus.current = null
    cancelPendingRef.current?.()
    cancelPendingRef.current = null
  }, [])

  const schedulePending = useCallback(
    (collapseKey: string) => {
      clearPending()
      pendingHeaderFocus.current = collapseKey
      const cancel = () => clearPending()
      const onFocusIn = (event: FocusEvent) => {
        const target = event.target
        if (
          target instanceof HTMLButtonElement &&
          target.dataset.threadGroupHeader === collapseKey
        ) {
          return
        }
        clearPending()
      }
      document.addEventListener('focusin', onFocusIn, true)
      document.addEventListener('pointerdown', cancel, true)
      document.addEventListener('wheel', cancel, true)
      cancelPendingRef.current = () => {
        document.removeEventListener('focusin', onFocusIn, true)
        document.removeEventListener('pointerdown', cancel, true)
        document.removeEventListener('wheel', cancel, true)
      }
    },
    [clearPending]
  )

  const handleHeaderMount = useCallback(
    (collapseKey: string, button: HTMLButtonElement) => {
      if (pendingHeaderFocus.current !== collapseKey) {
        return
      }
      const shouldFocus =
        document.activeElement === document.body || document.activeElement === null
      clearPending()
      if (shouldFocus) {
        button.focus({ preventScroll: true })
      }
    },
    [clearPending]
  )

  useEffect(() => clearPending, [clearPending])

  useLayoutEffect(() => {
    const key = pendingHeaderFocus.current
    if (!key) {
      return
    }
    if (!groupedRows) {
      clearPending()
      return
    }
    if (document.activeElement !== document.body && document.activeElement !== null) {
      clearPending()
      return
    }
    for (const button of activeRef.current?.querySelectorAll<HTMLButtonElement>(
      '[data-thread-group-header]'
    ) ?? []) {
      if (button.dataset.threadGroupHeader === key) {
        clearPending()
        button.focus({ preventScroll: true })
        break
      }
    }
  }, [activeRef, groupedRows, clearPending])

  return { schedulePending, handleHeaderMount }
}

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
  const [expanded, setExpanded] = useState(false)
  const savedTop = useRef<number | null>(null)
  const count = doneThreads.length + (closed?.doneThreads.length ?? 0)
  const hasDone = count > 0
  const { rows: openRows, current: openCurrent } = useThreadOrder(threads, closed?.threads)
  const doneOrder = useThreadOrder(
    expanded ? doneThreads : [],
    expanded ? closed?.doneThreads : undefined
  )
  const homeLabel = t('threads.home', 'No project')
  const fallbackLabel = t('threads.unknownWorkspace', 'Other')
  const grouped = useMemo(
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
  const { schedulePending: schedulePendingHeaderFocus, handleHeaderMount } =
    useThreadGroupHeaderFocus(active, grouped?.rows ?? null)
  // A thread can move between groups without changing its key. Ignore unrelated row changes.
  const revealNaturalRow = useEffectEvent(() => {
    if (grouped && grouped.rows.length < VIRTUALIZED_LIST_MIN_ROWS) {
      active.current?.querySelector('[data-current]')?.scrollIntoView({ block: 'nearest' })
    }
  })
  useLayoutEffect(() => {
    if (grouped?.activeRowKey !== undefined) {
      revealNaturalRow()
    }
  }, [grouped?.activeRowKey, grouped?.selectedGroupKey])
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

  const openList = grouped ? (
    <VirtualizedList
      rows={grouped.rows}
      getRowKey={groupedRowKey}
      activeRowKey={grouped.activeRowKey}
      stickyRowKeys={grouped.headerKeys}
      stickyRowHeightPx={GROUP_HEADER_HEIGHT_PX}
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
              onMount={handleHeaderMount}
              onToggle={(button) => {
                if (onToggleGroup && document.activeElement === button) {
                  schedulePendingHeaderFocus(row.collapseKey)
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
