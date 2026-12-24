import { useCallback, type MutableRefObject } from 'react'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { VirtualMarkdownPreviewNavigation } from '../viewport/use-markdown-preview-navigation'

/** Steps the preview's active search match; returns false when there was nothing to step to. */
export function useMarkdownPreviewMatchNavigation(
  foundation: MarkdownPreviewFoundation,
  largePreview: boolean,
  largeNavigationRef?: MutableRefObject<VirtualMarkdownPreviewNavigation | null>
): (direction: 1 | -1) => boolean {
  const { matchCount, matchesRef, setActiveMatchIndex, setSearchRevision } = foundation
  return useCallback(
    (direction: 1 | -1): boolean => {
      const count = largePreview ? matchCount : matchesRef.current.length
      const largeNavigation = largePreview ? (largeNavigationRef?.current ?? null) : null
      // Why: a large preview whose navigator is not mounted yet (loading or failed) cannot step,
      // and its count may still be the DOM preview's, so the chord must reach global owners.
      if (count === 0 || (largePreview && !largeNavigation)) {
        return false
      }
      largeNavigation?.search()
      setActiveMatchIndex((cur) => {
        const base = cur >= 0 ? cur : direction === 1 ? -1 : 0
        return (base + direction + count) % count
      })
      // Why: wrapping onto the same index (one match) is a no-op state update, so bump the
      // revision to rerun the reveal and scroll back to the match.
      setSearchRevision((revision) => revision + 1)
      return true
    },
    [
      largeNavigationRef,
      largePreview,
      matchCount,
      matchesRef,
      setActiveMatchIndex,
      setSearchRevision
    ]
  )
}
