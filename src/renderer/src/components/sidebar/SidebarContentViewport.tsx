import type { ReactNode } from 'react'
import { useDndContext } from '@dnd-kit/core'

/** Scroll fixed section minima in short windows while the bottom toolbar stays reachable. */
export function SidebarContentViewport({ children }: { children: ReactNode }): React.JSX.Element {
  const { active } = useDndContext()
  return (
    <div
      data-sidebar-content-viewport=""
      className="worktree-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]"
      data-sidebar-drag-active={active ? '' : undefined}
      // Why: this wrapper only scrolls in short windows; a reserved lane here would stack on the
      // nested lists' own lane and push every card further from the right edge than the left.
      style={{ scrollbarGutter: 'auto' }}
    >
      {children}
    </div>
  )
}
