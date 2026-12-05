import { useCallback, useRef } from 'react'

/** Height of a toast floating over the bottom of the Projects list; the list pads its scroll end by it. */
export const PROJECTS_LIST_BOTTOM_INSET_VAR = '--projects-list-bottom-inset'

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
