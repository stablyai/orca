import { useCallback, useRef } from 'react'

/** Height of a toast floating over the bottom of the Projects list; the list pads its scroll end by it. */
export const PROJECTS_LIST_BOTTOM_INSET_VAR = '--projects-list-bottom-inset'
const PROJECTS_LIST_SLOT_SELECTOR = '[data-sidebar-projects-list]'

/** Publishes the measured layer height on its parent slot so the last rows can scroll clear of it. */
export function useProjectsListBottomInset(): (node: HTMLElement | null) => void {
  const cleanupRef = useRef<(() => void) | null>(null)
  return useCallback((node: HTMLElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    const slot = node?.parentElement
    if (!node || !slot) {
      return
    }
    const observer = new ResizeObserver(() => {
      slot.style.setProperty(PROJECTS_LIST_BOTTOM_INSET_VAR, `${node.offsetHeight}px`)
    })
    observer.observe(node)
    cleanupRef.current = () => {
      observer.disconnect()
      slot.style.removeProperty(PROJECTS_LIST_BOTTOM_INSET_VAR)
    }
  }, [])
}

/** Pixels of the scroller's bottom edge covered by a floating toast; 0 outside the Projects list. */
export function readProjectsListBottomInset(scroller: Element): number {
  const slot = scroller.closest<HTMLElement>(PROJECTS_LIST_SLOT_SELECTOR)
  return Number.parseFloat(slot?.style.getPropertyValue(PROJECTS_LIST_BOTTOM_INSET_VAR) ?? '') || 0
}

const SCROLL_END_SPACER_STYLE: React.CSSProperties = {
  height: `var(${PROJECTS_LIST_BOTTOM_INSET_VAR}, 0px)`,
  flexShrink: 0
}

/** Last child of a Projects list scroller so its end can scroll clear of the floating toast. */
export function ProjectsListScrollEndSpacer(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-projects-list-scroll-end-spacer=""
      style={SCROLL_END_SPACER_STYLE}
    />
  )
}
