import { useLayoutEffect } from 'react'
import type React from 'react'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import type { DiffSection } from '../../diff/sections/diff-section-types'

/** Collapses test sections while tests are hidden; unhiding expands only the ones it collapsed. */
export function useCollapseTestSections({
  hide,
  sections,
  setSections,
  toggleSection
}: {
  hide: boolean
  sections: DiffSection[]
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  toggleSection: (index: number) => void
}): void {
  useLayoutEffect(() => {
    const decisions = new Map<string, boolean | undefined>()
    sections.forEach((section, index) => {
      // Each section is decided once, so a hand-expanded test section stays open until a rebuild.
      if (hide === (section.collapsedByHide !== undefined)) {
        return
      }
      const collapse = hide && !section.collapsed && isHideableTestPath(section.path)
      decisions.set(section.key, hide ? collapse : undefined)
      if (collapse || (section.collapsedByHide && section.collapsed)) {
        toggleSection(index)
      }
    })
    if (decisions.size > 0) {
      setSections((prev) =>
        prev.map((section) =>
          decisions.has(section.key)
            ? { ...section, collapsedByHide: decisions.get(section.key) }
            : section
        )
      )
    }
  }, [hide, sections, setSections, toggleSection])
}
