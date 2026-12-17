import { useEffect, useRef } from 'react'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { hasUnsavedEdit } from './combined-diff-section-load-state'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'

/** Reloads a section kept across a Git change for its unsaved edit, once that edit is gone:
 *  its old side still shows the file from before the change (for example before it was staged). */
export function useCombinedDiffStaleBaselineRefresh({
  sections,
  registry: { requestSectionReloadRef }
}: {
  sections: DiffSection[]
  registry: Pick<CombinedDiffSectionLoadRegistry, 'requestSectionReloadRef'>
}): void {
  // One reload per clean spell: the loader clears the marker when it accepts a result, and drops
  // the result if the user types again, so a new edit re-arms the reload instead of looping.
  const requestedRef = useRef(new Set<string>())
  useEffect(() => {
    const requested = requestedRef.current
    sections.forEach((section, index) => {
      if (!section.baselineStale || hasUnsavedEdit(section)) {
        requested.delete(section.key)
      } else if (!requested.has(section.key)) {
        requested.add(section.key)
        requestSectionReloadRef.current(index)
      }
    })
  }, [requestSectionReloadRef, sections])
}
