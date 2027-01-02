import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { useProjectsCollapseShortcut } from '../../worktree-list/controls/use-projects-collapse-shortcut'
import { setAllProjectsCollapsed } from '../../worktree-list/listing/project-collapse-all'
import { cancelPendingProjectsReveal } from '../../worktree-list/navigation/pending-reveal-inputs'
import {
  isSectionKey,
  PROJECTS_OPEN,
  type ThreadListHeader,
  type ThreadListRow
} from './unified-thread-rows'

const projectHeadings = (rows: readonly ThreadListRow[]): ThreadListHeader[] =>
  rows.filter((row) => row.kind === 'header').filter(({ key }) => !isSectionKey(key))

/** The cards' collapse-all and its shortcut, for the thread list's own headings. */
export function useThreadListCollapse(
  rows: readonly ThreadListRow[],
  build: (folded: ReadonlySet<string>) => ThreadListRow[]
): { allCollapsed: boolean; toggle: (() => void) | null } {
  const shown = projectHeadings(rows)
  const allCollapsed = shown.every(({ folded }) => folded)
  const toggle = useCallback((): void => {
    const state = useAppStore.getState()
    void state.recordFeatureInteraction('projects-collapse-all')
    if (!allCollapsed) {
      cancelPendingProjectsReveal()
    }
    const keys = projectHeadings(build(PROJECTS_OPEN)).map(({ key }) => key)
    // A stored key folds most headings, but opens these.
    const openKeys = keys.filter((key) => PROJECTS_OPEN.has(key))
    const foldKeys = keys.filter((key) => !PROJECTS_OPEN.has(key))
    const folds = setAllProjectsCollapsed(state.collapsedGroups, foldKeys, !allCollapsed)
    state.setCollapsedGroups(setAllProjectsCollapsed(folds, openKeys, allCollapsed))
  }, [allCollapsed, build])
  const enabled = shown.length > 0
  useProjectsCollapseShortcut(enabled, toggle)
  return { allCollapsed, toggle: enabled ? toggle : null }
}
