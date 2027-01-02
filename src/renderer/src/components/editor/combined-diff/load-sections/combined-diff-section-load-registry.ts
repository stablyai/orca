import { useEffect, useRef } from 'react'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  createCombinedDiffLoadScheduler,
  type CombinedDiffLoadScheduler
} from './combined-diff-load-scheduler'

// Coalesce repeated rebase writes to the same path into one refetch window.
export const COMBINED_DIFF_SECTION_RELOAD_COALESCE_MS = 300

export function clearPendingSectionReloadTimers(timers: Map<number, number>): void {
  for (const timer of timers.values()) {
    window.clearTimeout(timer)
  }
  timers.clear()
}

// Share loader/retry/revalidation bookkeeping and callback refs that break the loader–retry cycle.
export type CombinedDiffSectionLoadRegistry = {
  generationRef: React.RefObject<number>
  onLoadChangeRef: React.RefObject<((settledIndex?: number) => void) | null>
  deferredLoadRequestsRef: React.RefObject<Set<number>>
  loadSchedulerRef: React.RefObject<CombinedDiffLoadScheduler>
  loadSectionRef: React.RefObject<(index: number) => Promise<void>>
  loadedIndicesRef: React.RefObject<Set<number>>
  loadingIndicesRef: React.RefObject<Set<number>>
  pendingIndexOidReloadsRef: React.RefObject<Map<number, string>>
  reloadTimersRef: React.RefObject<Map<number, number>>
  renderedIndicesRef: React.RefObject<Set<number>>
  requestSectionReloadRef: React.RefObject<(index: number, pinnedIndexOid?: string) => void>
  retrySectionRef: React.RefObject<(index: number) => void>
  sectionLoadTokensRef: React.RefObject<Map<number, number>>
  sectionsRef: React.RefObject<DiffSection[]>
  supersededLoadIndicesRef: React.RefObject<Set<number>>
}

export type SectionLoadState = Pick<
  CombinedDiffSectionLoadRegistry,
  | 'deferredLoadRequestsRef'
  | 'loadedIndicesRef'
  | 'pendingIndexOidReloadsRef'
  | 'reloadTimersRef'
  | 'sectionLoadTokensRef'
  | 'supersededLoadIndicesRef'
>

/** Forgets what was loaded or requested for rows that now show another file. A read still
 *  running for such a row is discarded when it settles, and the row is then read again. */
export function resetSectionLoadState(
  registry: SectionLoadState,
  indices: readonly number[]
): void {
  const tokens = registry.sectionLoadTokensRef.current
  for (const index of indices) {
    registry.loadedIndicesRef.current.delete(index)
    registry.deferredLoadRequestsRef.current.delete(index)
    registry.pendingIndexOidReloadsRef.current.delete(index)
    registry.supersededLoadIndicesRef.current.delete(index)
    window.clearTimeout(registry.reloadTimersRef.current.get(index))
    registry.reloadTimersRef.current.delete(index)
    tokens.set(index, (tokens.get(index) ?? 0) + 1)
  }
}

export function useCombinedDiffSectionLoadRegistry(
  sections: DiffSection[]
): CombinedDiffSectionLoadRegistry {
  const onLoadChangeRef = useRef<((settledIndex?: number) => void) | null>(null)
  const loadedIndicesRef = useRef<Set<number>>(new Set())
  const loadingIndicesRef = useRef<Set<number>>(new Set())
  const deferredLoadRequestsRef = useRef<Set<number>>(new Set())
  // Status-triggered reloads target the index oid that triggered them; explicit reloads carry none.
  const pendingIndexOidReloadsRef = useRef<Map<number, string>>(new Map())
  const sectionsRef = useRef<DiffSection[]>([])
  const generationRef = useRef(0)
  // Per-section tokens keep sibling reloads from discarding unrelated in-flight loads.
  const sectionLoadTokensRef = useRef<Map<number, number>>(new Map())
  const renderedIndicesRef = useRef<Set<number>>(new Set())
  const reloadTimersRef = useRef<Map<number, number>>(new Map())
  // After one mid-flight invalidation discards a load, allow the next result to commit.
  const supersededLoadIndicesRef = useRef<Set<number>>(new Set())
  const loadSectionRef = useRef<(index: number) => Promise<void>>(async () => {})
  const retrySectionRef = useRef<(index: number) => void>(() => {})
  const requestSectionReloadRef = useRef<(index: number, pinnedIndexOid?: string) => void>(() => {})
  const loadSchedulerRef = useRef<ReturnType<typeof createCombinedDiffLoadScheduler>>(undefined!)
  loadSchedulerRef.current ??= createCombinedDiffLoadScheduler({
    loadSection: async (index) => {
      const generation = generationRef.current
      try {
        await loadSectionRef.current(index)
      } finally {
        if (generation === generationRef.current) {
          onLoadChangeRef.current?.(index)
        }
      }
    },
    getRenderedIndices: () => renderedIndicesRef.current,
    isSectionExpanded: (index) => sectionsRef.current[index]?.collapsed === false
  })
  sectionsRef.current = sections

  useEffect(() => {
    // Reset revives the scheduler after Strict Mode’s cleanup replay.
    const scheduler = loadSchedulerRef.current
    const reloadTimers = reloadTimersRef.current
    scheduler.reset()
    return () => {
      clearPendingSectionReloadTimers(reloadTimers)
      scheduler.dispose()
    }
  }, [])

  return {
    generationRef,
    onLoadChangeRef,
    deferredLoadRequestsRef,
    loadSchedulerRef,
    loadSectionRef,
    loadedIndicesRef,
    loadingIndicesRef,
    pendingIndexOidReloadsRef,
    reloadTimersRef,
    renderedIndicesRef,
    requestSectionReloadRef,
    retrySectionRef,
    sectionLoadTokensRef,
    sectionsRef,
    supersededLoadIndicesRef
  }
}
