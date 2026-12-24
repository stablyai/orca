import { useCallback } from 'react'
import { useSectionFolds } from '../../components/list/section-fold'
import type { Section, WorkspaceListItem } from '../../worktree/workspace-list/workspace-list-types'

export function sectionFoldKey(section: Section): string {
  return section.collapseKey ?? section.key
}

const withData = (section: Section, data: readonly WorkspaceListItem[]): Section => ({
  ...section,
  data: [...data]
})

/** The workspace lists' heading folds: `useSectionFolds` over their collapsed groups. */
export function useHostListFolds({
  sections,
  collapsedGroups,
  toggleCollapsed,
  reduced
}: {
  sections: readonly Section[]
  collapsedGroups: ReadonlySet<string>
  toggleCollapsed: (collapseKey: string) => void
  reduced: boolean
}) {
  const isClosed = useCallback(
    (section: Section) => collapsedGroups.has(sectionFoldKey(section)),
    [collapsedGroups]
  )
  const folds = useSectionFolds<WorkspaceListItem, Section>({
    sections,
    foldKeyOf: sectionFoldKey,
    isClosed,
    withData,
    reduced
  })
  const { begin } = folds
  const toggle = useCallback(
    (collapseKey: string) => {
      begin(collapseKey)
      toggleCollapsed(collapseKey)
    },
    [begin, toggleCollapsed]
  )
  return { sections: folds.sections, toggle, phaseOf: folds.phaseOf }
}
