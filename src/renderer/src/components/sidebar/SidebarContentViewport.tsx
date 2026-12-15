import type { CSSProperties, ReactNode } from 'react'
import { useDndContext } from '@dnd-kit/core'
import { useScrolledUnder } from '@/lib/list-interaction/use-scrolled-under'
import { useAppStore } from '@/store'
import { leftSidebarRowScale } from '../../../../shared/sidebar-list/appearance/left-sidebar-appearance'
import { SidebarRowScaleContext } from './sidebar-row-scale-context'

/** Scroll fixed section minima in short windows while the bottom toolbar stays reachable. */
export function SidebarContentViewport({ children }: { children: ReactNode }): React.JSX.Element {
  const { active } = useDndContext()
  const [sentinel, scrolledUnder] = useScrolledUnder()
  const scale = useAppStore((s) => leftSidebarRowScale(s.settings?.leftSidebarFontSize))
  const style: CSSProperties & { '--left-sidebar-row-scale': number } = {
    // The nested lists reserve their own scrollbar lanes.
    scrollbarGutter: 'auto',
    '--left-sidebar-row-scale': scale
  }
  return (
    <div
      data-sidebar-content-viewport=""
      className="worktree-sidebar-scrollbar relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]"
      data-sidebar-drag-active={active ? '' : undefined}
      style={style}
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
      <SidebarRowScaleContext.Provider value={scale}>{children}</SidebarRowScaleContext.Provider>
    </div>
  )
}
