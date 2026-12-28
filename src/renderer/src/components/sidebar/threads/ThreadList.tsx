import { useThreadOrder } from './use-thread-order'
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { Collapse } from '@/components/ui/collapse'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { DoneHeader } from './ThreadCard'
import type { SidebarThread } from './thread-history'
import { cn } from '@/lib/class-names'

const DONE_HEADER_HEIGHT_PX = 36 // h-7 plus pt-2
const threadKey = (thread: SidebarThread | string) =>
  typeof thread === 'string' ? thread : thread.paneKey

function ThreadOrderList({
  order,
  done = false,
  selectedKey,
  scroller,
  renderRow
}: {
  order: ReturnType<typeof useThreadOrder>
  done?: boolean
  selectedKey?: string
  scroller: HTMLDivElement | null
  renderRow: (thread: SidebarThread) => ReactNode
}) {
  return (
    <VirtualizedList
      rows={order.rows}
      getRowKey={threadKey}
      activeRowKey={selectedKey}
      revealActiveRowOnKeyChangeOnly
      scrollElement={scroller}
      scrollPaddingStart={done ? DONE_HEADER_HEIGHT_PX : 0}
      scrollPaddingEnd={done ? 0 : DONE_HEADER_HEIGHT_PX}
      estimateRowHeightPx={50}
      renderRow={(row) => {
        const thread = typeof row === 'string' ? order.current.get(row) : row
        return thread ? renderRow(thread) : null
      }}
    />
  )
}

function DoneThreadList({
  doneThreads,
  closedDoneThreads,
  selectedKey,
  scroller,
  renderRow
}: {
  doneThreads: readonly SidebarThread[]
  closedDoneThreads?: readonly SidebarThread[]
  selectedKey?: string
  scroller: HTMLDivElement | null
  renderRow: (thread: SidebarThread) => ReactNode
}) {
  const doneOrder = useThreadOrder(doneThreads, closedDoneThreads)
  return (
    <ThreadOrderList
      order={doneOrder}
      done
      selectedKey={selectedKey}
      scroller={scroller}
      renderRow={renderRow}
    />
  )
}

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
  const count = doneThreads.length + (closed?.doneThreads.length ?? 0)
  const hasDone = count > 0
  const openOrder = useThreadOrder(threads, closed?.threads)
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

  return (
    <div ref={ref} className="worktree-sidebar-scrollbar min-h-0 scroll-py-9 overflow-y-auto pl-1">
      <div ref={active}>
        <ThreadOrderList
          order={openOrder}
          selectedKey={selectedKey}
          scroller={scroller}
          renderRow={renderRow}
        />
      </div>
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
      <Collapse open={expanded && hasDone}>
        <DoneThreadList
          doneThreads={doneThreads}
          closedDoneThreads={closed?.doneThreads}
          selectedKey={selectedKey}
          scroller={scroller}
          renderRow={renderRow}
        />
      </Collapse>
    </div>
  )
}
