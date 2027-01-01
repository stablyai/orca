import { useEffect } from 'react'
import type React from 'react'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  readCombinedDiffViewMemory,
  rememberCombinedDiffView,
  type CombinedDiffViewLease
} from './combined-diff-view-cache'

export function useCombinedDiffViewPersist({
  combinedGitStatusSignature,
  entryCount,
  entrySignature,
  listSnapshot,
  memoryLeaseRef,
  scrollContainerRef,
  sectionHeights,
  sections,
  loadedIndicesRef,
  viewStateKey
}: {
  combinedGitStatusSignature: string
  entryCount: number
  entrySignature: string
  listSnapshot: readonly GitStatusEntry[] | undefined
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  sectionHeights: Record<number, number>
  sections: DiffSection[]
  loadedIndicesRef: React.RefObject<Set<number>>
  viewStateKey: string
}): void {
  useEffect(() => {
    if (sections.length === 0 && entryCount > 0) {
      return
    }
    rememberCombinedDiffView(memoryLeaseRef.current, {
      scrollTop:
        readCombinedDiffViewMemory(viewStateKey)?.scrollTop ??
        scrollContainerRef.current?.scrollTop ??
        0,
      view: {
        entrySignature,
        gitStatusSignature: combinedGitStatusSignature,
        sections,
        sectionHeights,
        listSnapshot,
        loadedIndices: Array.from(loadedIndicesRef.current).filter(
          (index) => !sections[index]?.loading
        )
      }
    })
  }, [
    combinedGitStatusSignature,
    entryCount,
    entrySignature,
    listSnapshot,
    loadedIndicesRef,
    memoryLeaseRef,
    scrollContainerRef,
    sectionHeights,
    sections,
    viewStateKey
  ])
}
