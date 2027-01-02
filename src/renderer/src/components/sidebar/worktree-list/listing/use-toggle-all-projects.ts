import { useCallback, useRef } from 'react'
import { useAppStore } from '@/store'
import { cancelPendingProjectsReveal } from '../navigation/pending-reveal-inputs'
import {
  areAllProjectsCollapsed,
  getProjectGroupDescendantCollapseKeys,
  setAllProjectsCollapsed
} from './project-collapse-all'

// The button, shortcut and Alt-click share this handler, so each records the viewport's section-toggle anchor.
export function useToggleAllProjects(
  projectCollapseKeys: readonly string[],
  effectiveCollapsedGroups: ReadonlySet<string>
) {
  const allProjectsCollapsed = areAllProjectsCollapsed(
    projectCollapseKeys,
    effectiveCollapsedGroups
  )
  const recordSectionToggleScrollAnchorRef = useRef<(toggledKeys: readonly string[]) => void>(null)
  const handleToggleAllProjects = useCallback(() => {
    const state = useAppStore.getState()
    void state.recordFeatureInteraction('projects-collapse-all')
    // Direction follows what is displayed, which may differ from stored state while a picker forces sections open.
    const collapse = !allProjectsCollapsed
    recordSectionToggleScrollAnchorRef.current?.(collapse ? projectCollapseKeys : [])
    if (collapse) {
      cancelPendingProjectsReveal()
    }
    state.setCollapsedGroups(
      setAllProjectsCollapsed(state.collapsedGroups, projectCollapseKeys, collapse)
    )
  }, [allProjectsCollapsed, projectCollapseKeys])
  const handleCollapseProjectGroup = useCallback((groupKey: string) => {
    const state = useAppStore.getState()
    const keys = getProjectGroupDescendantCollapseKeys(state.collapsedGroups, groupKey)
    if (keys.length === 0) {
      return
    }
    recordSectionToggleScrollAnchorRef.current?.()
    cancelPendingProjectsReveal()
    state.setCollapsedGroups(setAllProjectsCollapsed(state.collapsedGroups, keys, true))
  }, [])
  return {
    allProjectsCollapsed,
    handleToggleAllProjects,
    handleCollapseProjectGroup,
    recordSectionToggleScrollAnchorRef
  }
}
