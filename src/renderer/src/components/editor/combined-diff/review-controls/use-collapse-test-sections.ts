import { useLayoutEffect, useRef } from 'react'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import type { DiffSection } from '../../diff/sections/diff-section-types'

/** Collapses test sections while tests are hidden; unhiding expands only the ones it collapsed. */
export function useCollapseTestSections({
  hide,
  sections,
  toggleSection,
  generation
}: {
  hide: boolean
  sections: readonly Pick<DiffSection, 'key' | 'path' | 'collapsed'>[]
  toggleSection: (index: number) => void
  /** Bumps when sections are rebuilt fresh, which reopens every section. */
  generation: number
}): void {
  // Section key -> whether hiding collapsed it.
  const decidedRef = useRef(new Map<string, boolean>())
  const generationRef = useRef(generation)
  useLayoutEffect(() => {
    const decided = decidedRef.current
    const rebuilt = generation !== generationRef.current
    generationRef.current = generation
    if (!hide) {
      sections.forEach((section, index) => {
        if (decided.get(section.key) && section.collapsed) {
          toggleSection(index)
        }
      })
      decided.clear()
      return
    }
    sections.forEach((section, index) => {
      const collapsedByHide = decided.get(section.key)
      if (collapsedByHide === undefined) {
        // Each key is decided once, so a hand-expanded test section stays open until a rebuild.
        const collapse = !section.collapsed && isHideableTestPath(section.path)
        decided.set(section.key, collapse)
        if (collapse) {
          toggleSection(index)
        }
      } else if (rebuilt && collapsedByHide && !section.collapsed) {
        toggleSection(index)
      }
    })
  }, [generation, hide, sections, toggleSection])
}
