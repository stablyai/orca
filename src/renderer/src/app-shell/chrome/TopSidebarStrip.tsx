import { useState } from 'react'
import type React from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'

/** Full-width strip above the content: the list keeps its width, the chat gets the rest. */
export function TopSidebarStrip({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [height, setHeight] = useState(240)
  const { containerRef, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    axis: 'y',
    width: height,
    minWidth: 120,
    maxWidth: Math.max(200, Math.round(window.innerHeight * 0.6)),
    deltaSign: 1,
    setWidth: setHeight,
    applyRenderedSize: (container, size) => {
      container.style.height = `${size}px`
    }
  })
  return (
    <div
      ref={containerRef}
      data-left-sidebar-top=""
      style={{ height }}
      className="relative flex w-full shrink-0 flex-row overflow-hidden border-b border-border bg-app-canvas"
    >
      {children}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize top sidebar"
        className="absolute inset-x-0 bottom-0 z-20 h-2 cursor-row-resize"
        onMouseDown={onResizeStart}
      />
    </div>
  )
}
