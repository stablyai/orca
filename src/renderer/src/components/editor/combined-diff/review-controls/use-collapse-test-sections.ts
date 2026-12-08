import { useLayoutEffect, useRef } from 'react'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import type { DiffSection } from '../../diff/sections/diff-section-types'

// Per diff, section key -> whether hiding collapsed it; module state so a reopened tab can still undo it.
const decidedByView = new Map<string, Map<string, boolean>>()

/** Collapses test sections while tests are hidden; unhiding expands only the ones it collapsed. */
export function useCollapseTestSections({
  hide,
  sections,
  toggleSection,
  generation,
  contentKey
}: {
  hide: boolean
  sections: readonly Pick<DiffSection, 'key' | 'path' | 'collapsed'>[]
  toggleSection: (index: number) => void
  /** Bumps when sections are rebuilt fresh, which reopens every section. */
  generation: number
  /** The diff's content key, not the tab-scoped view key, so a reopened tab finds the record. */
  contentKey: string
}): void {
  const generationRef = useRef(generation)
  useLayoutEffect(() => {
    // Sections arrive after the restore effect; deciding on an empty list would drop the record.
    if (sections.length === 0) {
      return
    }
    const rebuilt = generation !== generationRef.current
    generationRef.current = generation
    const existing = decidedByView.get(contentKey)
    if (!hide) {
      sections.forEach((section, index) => {
        if (existing?.get(section.key) && section.collapsed) {
          toggleSection(index)
        }
      })
      decidedByView.delete(contentKey)
      return
    }
    const decided = existing ?? new Map<string, boolean>()
    decidedByView.set(contentKey, decided)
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
  }, [generation, hide, sections, toggleSection, contentKey])
}
