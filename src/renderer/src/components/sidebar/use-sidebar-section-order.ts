import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  sidebarSectionIdFromDragId,
  sidebarSectionOrder,
  swapSidebarSections,
  type SidebarSectionId
} from '../../../../shared/sidebar-section-order'

/**
 * Bots, Office and Projects in their saved order. Dropping one section's header on another's swaps
 * the two; Bots and Projects keep their own saved order, Office its saved place.
 */
export function useSidebarSectionOrder(): {
  projectsFirst: boolean
  sectionOrder: readonly SidebarSectionId[]
  swapSections: (dragged: unknown, target: unknown) => void
} {
  const projectsFirst = useAppStore((s) => s.sidebarProjectsFirst)
  const officeIndex = useAppStore((s) => s.sidebarOfficeIndex)
  const sectionOrder = useMemo(
    () => sidebarSectionOrder(projectsFirst, officeIndex),
    [officeIndex, projectsFirst]
  )
  const swapSections = useCallback(
    (dragged: unknown, target: unknown) => {
      const from = sidebarSectionIdFromDragId(dragged)
      const to = sidebarSectionIdFromDragId(target)
      const next = from && to ? swapSidebarSections(sectionOrder, from, to) : null
      if (!next) {
        return
      }
      const state = useAppStore.getState()
      if (next.projectsFirst !== projectsFirst) {
        state.setSidebarProjectsFirst(next.projectsFirst)
      }
      // Compared with the saved place, not the rendered one: a default (null) place moves with
      // Projects, so a Bots/Projects swap must save Office's new place explicitly.
      if (next.officeIndex !== officeIndex) {
        state.setSidebarOfficeIndex(next.officeIndex)
      }
    },
    [officeIndex, projectsFirst, sectionOrder]
  )
  return { projectsFirst, sectionOrder, swapSections }
}
