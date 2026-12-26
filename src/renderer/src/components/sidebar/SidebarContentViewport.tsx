import type { ReactNode } from 'react'
import { useDndContext } from '@dnd-kit/core'
import { useScrolledUnder } from '@/lib/list-interaction/use-scrolled-under'

/** Scroll fixed section minima in short windows while the bottom toolbar stays reachable. */
export function SidebarContentViewport({ children }: { children: ReactNode }): React.JSX.Element {
  const { active } = useDndContext()
  const [sentinel, scrolledUnder] = useScrolledUnder()
  return (
    <div
      data-sidebar-content-viewport=""
      className="worktree-sidebar-scrollbar relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]"
      data-sidebar-drag-active={active ? '' : undefined}
      // Why: this wrapper only scrolls in short windows; a reserved lane here would stack on the
      // nested lists' own lane and push every card further from the right edge than the left.
      style={{ scrollbarGutter: 'auto' }}
    >
      <div
        ref={sentinel}
        aria-hidden
        className="pointer-events-none invisible absolute inset-x-0 top-0 h-0"
      />
      {/* The titlebar above has no rule; this one shows only while rows are scrolled under it. */}
      <div
        aria-hidden
        data-scrolled-under={scrolledUnder ? '' : undefined}
        className="pointer-events-none sticky top-0 z-40 -mb-px h-px shrink-0 bg-worktree-sidebar-border opacity-0 data-[scrolled-under]:opacity-100"
      />
      {children}
    </div>
  )
}
