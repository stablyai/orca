import type { ThreadParents } from '../../../../../shared/rpc-contract/threads/thread-delegations-params'
import { useThreadRows, type ThreadRow } from './thread-tree'
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { DoneHeader } from './ThreadCard'
import type { SidebarThread } from './thread-history'
import { cn } from '@/lib/class-names'

const DONE_HEADER_HEIGHT_PX = 36 // h-7 plus pt-2

const none: readonly SidebarThread[] = []
const noParents: ThreadParents = {}
const isExpanded = () => false

export function ThreadList({
  threads,
  doneThreads,
  parents = noParents,
  isCollapsed = isExpanded,
  selectedKey,
  renderRow,
  listRef
}: {
  threads: readonly SidebarThread[]
  doneThreads: readonly SidebarThread[]
  parents?: ThreadParents
  isCollapsed?: (thread: SidebarThread) => boolean
  selectedKey?: string
  renderRow: (row: ThreadRow) => ReactNode
  listRef?: Ref<HTMLDivElement>
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const ref = useComposedRefs(setScroller, listRef)
  const active = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const savedTop = useRef<number | null>(null)
  const count = doneThreads.length
  const hasDone = count > 0
  const openRows = useThreadRows(threads, parents, isCollapsed)
  const doneRows = useThreadRows(expanded ? doneThreads : none, parents, isCollapsed)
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

  const list = (rows: ThreadRow[], done = false) => (
    <VirtualizedList
      rows={rows}
      getRowKey={(row) => row.thread.paneKey}
      activeRowKey={selectedKey}
      revealActiveRowOnKeyChangeOnly
      scrollElement={scroller}
      scrollPaddingStart={done ? DONE_HEADER_HEIGHT_PX : 0}
      scrollPaddingEnd={done ? 0 : DONE_HEADER_HEIGHT_PX}
      estimateRowHeightPx={50}
      renderRow={renderRow}
    />
  )
  return (
    <div
      ref={ref}
      data-thread-sidebar-list=""
      className="worktree-sidebar-scrollbar min-h-0 scroll-py-9 overflow-y-auto pl-1"
    >
      <div ref={active}>{list(openRows)}</div>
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
      {expanded && hasDone && list(doneRows, true)}
    </div>
  )
}
