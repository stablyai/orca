import { useLayoutEffect, useRef } from 'react'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import type { DiffSection } from '../../diff/sections/diff-section-types'

/** Collapses test sections while tests are hidden; unhiding expands only the ones it collapsed. */
export function useCollapseTestSections(
  hide: boolean,
  sections: readonly DiffSection[],
  toggleSection: (index: number) => void
): void {
  // Section key -> whether this hook collapsed it; each key is decided once so manual toggles stick.
  const decidedRef = useRef(new Map<string, boolean>())
  useLayoutEffect(() => {
    const decided = decidedRef.current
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
      if (decided.has(section.key)) {
        return
      }
      const collapse = !section.collapsed && isHideableTestPath(section.path)
      decided.set(section.key, collapse)
      if (collapse) {
        toggleSection(index)
      }
    })
  }, [hide, sections, toggleSection])
}
