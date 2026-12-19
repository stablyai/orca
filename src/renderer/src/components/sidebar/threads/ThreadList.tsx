import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { DoneHeader } from './ThreadCard'
import type { SidebarThread } from './thread-history'

const threadKey = (thread: SidebarThread) => thread.paneKey

export function ThreadList({
  threads,
  doneThreads,
  selectedKey,
  renderRow,
  listRef
}: {
  threads: readonly SidebarThread[]
  doneThreads: readonly SidebarThread[]
  selectedKey?: string
  renderRow: (thread: SidebarThread) => ReactNode
  listRef?: Ref<HTMLDivElement>
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const ref = useComposedRefs(setScroller, listRef)
  const active = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const savedTop = useRef<number | null>(null)
  const hasDone = doneThreads.length > 0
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

  const list = (rows: readonly SidebarThread[]) => (
    <VirtualizedList
      rows={rows}
      getRowKey={threadKey}
      activeRowKey={selectedKey}
      revealActiveRowOnKeyChangeOnly
      scrollElement={scroller}
      estimateRowHeightPx={50}
      renderRow={renderRow}
    />
  )
  return (
    <div ref={ref} className="worktree-sidebar-scrollbar min-h-0 scroll-py-8 overflow-y-auto pl-1">
      <div ref={active}>{list(threads)}</div>
      <div className="sticky top-0 bottom-0 z-10 border-t border-worktree-sidebar-section-divider bg-worktree-sidebar">
        <DoneHeader
          count={doneThreads.length}
          expanded={expanded && hasDone}
          onToggle={() => {
            if (!expanded) {
              savedTop.current = scroller?.scrollTop ?? 0
            }
            setExpanded(!expanded)
          }}
        />
      </div>
      {expanded && hasDone && list(doneThreads)}
    </div>
  )
}
