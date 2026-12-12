import { useState } from 'react'
import type React from 'react'
import { useSidebarResize } from '@/hooks/useSidebarResize'

/** Height and bottom-drag handle for the top-docked left sidebar. */
export function useTopDockedSidebarHeight(active: boolean): {
  containerRef: React.RefObject<HTMLDivElement | null>
  style: React.CSSProperties | undefined
  onResizeStart: (event: React.MouseEvent) => void
} {
  const [height, setHeight] = useState(300)
  const { containerRef, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: active,
    axis: 'y',
    width: height,
    minWidth: 120,
    maxWidth: Math.max(200, Math.round(window.innerHeight * 0.6)),
    deltaSign: 1,
    setWidth: setHeight,
    applyRenderedSize: (container, size) => {
      container.style.setProperty('--top-sidebar-height', `${size}px`)
    }
  })
  return {
    containerRef,
    style: active ? ({ '--top-sidebar-height': `${height}px` } as React.CSSProperties) : undefined,
    onResizeStart
  }
}
