import { useThreadOrder, useVisibleThreads } from './use-thread-order'
import { useThreadDisplay } from './ThreadDisplayMenu'
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { DoneHeader } from './ThreadCard'
import type { SidebarThread } from './thread-history'
import { cn } from '@/lib/class-names'

const DONE_HEADER_HEIGHT_PX = 36 // h-7 plus pt-2
const threadKey = (thread: SidebarThread | string) =>
  typeof thread === 'string' ? thread : thread.paneKey

export function ThreadList({
  threads,
  doneThreads,
  closed,
  selectedKey,
  renderRow,
  listRef
}: {
  threads: readonly SidebarThread[]
  doneThreads: readonly SidebarThread[]
  closed?: { threads: readonly SidebarThread[]; doneThreads: readonly SidebarThread[] }
  selectedKey?: string
  renderRow: (thread: SidebarThread) => ReactNode
  listRef?: Ref<HTMLDivElement>
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const ref = useComposedRefs(setScroller, listRef)
  const active = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const savedTop = useRef<number | null>(null)
  const { showOnlyHomeThreads } = useThreadDisplay()
  const activeRows = useVisibleThreads(showOnlyHomeThreads, threads)
  const closedRows = useVisibleThreads(showOnlyHomeThreads, closed?.threads)
  const doneRows = useVisibleThreads(showOnlyHomeThreads, doneThreads)
  const closedDoneRows = useVisibleThreads(showOnlyHomeThreads, closed?.doneThreads)
  const count = doneRows.length + closedDoneRows.length
  const hasDone = count > 0
  const openOrder = useThreadOrder(activeRows, closedRows)
  const doneOrder = useThreadOrder(expanded ? doneRows : [], expanded ? closedDoneRows : undefined)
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

  const list = ({ rows, current }: ReturnType<typeof useThreadOrder>, done = false) => (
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
  return (
    <div
      ref={ref}
      data-thread-workspaces=""
      className="worktree-sidebar-scrollbar min-h-0 scroll-py-9 overflow-y-auto pl-1"
    >
      <div ref={active}>{list(openOrder)}</div>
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
      {expanded && hasDone && list(doneOrder, true)}
    </div>
  )
}
