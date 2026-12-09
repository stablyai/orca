import { useLayoutEffect, useState } from 'react'
import type React from 'react'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { DiffSection } from '../../diff/sections/diff-section-types'

/** A manual toggle takes a section back from test hiding; the hook re-marks its own after it. */
export function toggled(section: DiffSection): DiffSection {
  return {
    ...section,
    collapsed: !section.collapsed,
    collapsedByHide: section.collapsedByHide && false
  }
}

/** Collapses test sections while tests are hidden; unhiding expands only the ones it collapsed. Returns the tree-side setter. */
export function useCollapseTestSections({
  sections,
  setSections,
  toggleSection
}: {
  sections: DiffSection[]
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  toggleSection: (index: number) => void
}): (hide: boolean) => void {
  const sidebarHides = useAppStoreKey(
    'settings',
    (settings) => settings?.sourceControlHideTestFiles === true
  )
  const [treeHides, setTreeHides] = useState(false)
  const hide = sidebarHides || treeHides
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
  return setTreeHides
}
