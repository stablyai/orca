import { useCallback, useMemo } from 'react'
import type React from 'react'
import {
  VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT,
  type VirtualizedScrollAnchor
} from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { createLineageToggleHandlerCache } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import { getRenderRowKey, type RenderRow } from '../listing/render-row'
import { HOST_STICKY_PINNED_HEIGHT, type ActiveStickyIndexes } from './virtual-rows'

// Collapsing a section changes total height, so snapshot the anchor first or the viewport jumps.
export function useGroupToggleWithScrollAnchor(args: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
  activeStickyRef: React.RefObject<ActiveStickyIndexes>
  renderRows: readonly RenderRow[]
  toggleGroup: (key: string) => void
}) {
  const { scrollRef, scrollAnchorRef, activeStickyRef, renderRows, toggleGroup } = args
  const recordCurrentScrollAnchor = useCallback(() => {
    scrollRef.current?.dispatchEvent(new Event(VIRTUALIZED_SCROLL_ANCHOR_RECORD_EVENT))
  }, [scrollRef])
  const recordSectionToggleScrollAnchor = useCallback(
    (toggledKeys: readonly string[]) => {
      recordCurrentScrollAnchor()
      const anchor = scrollAnchorRef.current
      if (!anchor) {
        return
      }
      // Why: a collapse removes the rows under the pinned heading. Landing on that heading keeps
      // the user's project at the top; a host collapse also removes it, leaving the pinned host.
      const { groupIndex, hostIndex } = activeStickyRef.current
      const group = groupIndex === null ? undefined : renderRows[groupIndex]
      if (group?.type === 'header' && toggledKeys.includes(group.collapseKey ?? group.key)) {
        // Once collapsed it is no longer pinned, so scroll its own row to where it was pinned.
        scrollAnchorRef.current = {
          key: getRenderRowKey(group),
          offset: hostIndex === null ? 0 : -HOST_STICKY_PINNED_HEIGHT,
          scrollTop: anchor.scrollTop
        }
        return
      }
      const pinnedKeys = [groupIndex, hostIndex].flatMap((index) => {
        const row = index === null ? undefined : renderRows[index]
        const key = row ? getRenderRowKey(row) : undefined
        return key && key !== anchor.key ? [key] : []
      })
      if (pinnedKeys.length === 0) {
        return
      }
      scrollAnchorRef.current = {
        ...anchor,
        // The keys below no longer line up with the recorded offsets.
        fallbackOffsets: undefined,
        fallbackKeys: [
          ...pinnedKeys,
          ...(anchor.fallbackKeys ?? []).filter((key) => !pinnedKeys.includes(key))
        ]
      }
    },
    [activeStickyRef, recordCurrentScrollAnchor, renderRows, scrollAnchorRef]
  )
  const toggleGroupWithScrollAnchor = useCallback(
    (groupKey: string) => {
      recordSectionToggleScrollAnchor([groupKey])
      toggleGroup(groupKey)
    },
    [recordSectionToggleScrollAnchor, toggleGroup]
  )
  // Cache callbacks per group so WorktreeCard can retain its memoized identity.
  // Lineage rows are not sticky, so their toggles keep the plain anchor.
  const getLineageToggleHandler = useMemo(
    () =>
      createLineageToggleHandlerCache((groupKey) => {
        recordCurrentScrollAnchor()
        toggleGroup(groupKey)
      }),
    [recordCurrentScrollAnchor, toggleGroup]
  )

  return { toggleGroupWithScrollAnchor, getLineageToggleHandler, recordSectionToggleScrollAnchor }
}
