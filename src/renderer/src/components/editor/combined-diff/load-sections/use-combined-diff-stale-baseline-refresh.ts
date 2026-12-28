import { useEffect, useRef } from 'react'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'

/** Reloads a section kept across a Git change for its unsaved edit, once that edit is gone:
 *  its old side still shows the file from before the change (for example before it was staged). */
export function useCombinedDiffStaleBaselineRefresh({
  baselineReloads,
  registry: { requestSectionReloadRef }
}: {
  baselineReloads: readonly number[]
  registry: Pick<CombinedDiffSectionLoadRegistry, 'requestSectionReloadRef'>
}): void {
  const requestedRef = useRef<readonly number[]>([])
  useEffect(() => {
    if (requestedRef.current === baselineReloads) {
      return
    }
    requestedRef.current = baselineReloads
    for (const index of baselineReloads) {
      requestSectionReloadRef.current(index)
    }
  }, [requestSectionReloadRef, baselineReloads])
}
