import { useEffect, useLayoutEffect, useRef } from 'react'
import type React from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  getVirtualRowIndex,
  getVirtualRowTransform,
  GROUP_HEADER_ROW_HEIGHT,
  HOST_STICKY_PINNED_HEIGHT
} from './virtual-rows'

const ROW_START_ATTRIBUTE = 'data-worktree-virtual-row-start'
const COMMIT_DELAY_MS = 100
const PINNED_HEADERS_HEIGHT = HOST_STICKY_PINNED_HEIGHT + GROUP_HEADER_ROW_HEIGHT

/** Move mounted rows to their measured slots without React, and report what a render must still do. */
function writeLiveRowPositions(
  virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>,
  stickyHeaderIndexes: readonly number[]
): 'nothing' | 'mount-rows' | 'pin-header' {
  const content = virtualizer.scrollElement?.querySelector<HTMLElement>(
    '[data-worktree-sidebar-content]'
  )
  if (!content) {
    return 'pin-header'
  }
  const items = virtualizer.getVirtualItems()
  const measurements = virtualizer.measurementsCache
  let headerNearPin = false
  // Rows that left the window stay mounted until the next render, so move them too.
  for (const [key, row] of virtualizer.elementsCache) {
    const item = measurements[getVirtualRowIndex(row) ?? -1]
    if (!row.isConnected || item?.key !== key) {
      continue
    }
    const guides = row.querySelector<HTMLElement>('[data-worktree-lineage-guides]')
    if (guides) {
      guides.style.height = `${item.size}px`
    }
    if (row.getAttribute(ROW_START_ATTRIBUTE) === String(item.start)) {
      continue
    }
    row.setAttribute(ROW_START_ATTRIBUTE, String(item.start))
    // Keep a drag preview's trailing offset; a pinned header has no slot transform.
    row.style.transform = row.style.transform.replace(
      /^translateY\([^)]*\)/,
      getVirtualRowTransform(item.start)
    )
    // A header moving through the pinned slot can change which header pins.
    if (
      stickyHeaderIndexes.includes(item.index) &&
      item.start <= (virtualizer.scrollOffset ?? 0) + PINNED_HEADERS_HEIGHT
    ) {
      headerNearPin = true
    }
  }
  for (const backdrop of content.querySelectorAll<HTMLElement>('[data-worktree-family-segment]')) {
    const first = measurements[Number(backdrop.dataset.familyFirstIndex)]
    const last = measurements[Number(backdrop.dataset.familyLastIndex)]
    if (!first || !last) {
      continue
    }
    const height = last.end - first.start - Number(backdrop.dataset.familyTrailing)
    backdrop.style.height = `${Math.max(0, height)}px`
    backdrop.style.transform = backdrop.style.transform.replace(
      /^translateY\([^)]*\)/,
      getVirtualRowTransform(first.start)
    )
  }
  content.style.height = `${virtualizer.getTotalSize()}px`
  if (headerNearPin) {
    return 'pin-header'
  }
  return items.every((item) => virtualizer.elementsCache.has(item.key)) ? 'nothing' : 'mount-rows'
}

/** Skip the list render TanStack requests for each step of a card's height animation; render once it settles. */
export function useLiveRowPositions({
  virtualizer,
  stickyHeaderIndexes,
  pendingCardResize,
  commitRowPositions
}: {
  virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>
  stickyHeaderIndexes: readonly number[]
  pendingCardResize: React.RefObject<boolean>
  commitRowPositions: () => void
}): void {
  const uncommitted = useRef(false)
  const commitTimer = useRef<number>(undefined)

  // Every render replaces the virtualizer's options, so wrap its render callback after each one.
  useLayoutEffect(() => {
    if (uncommitted.current) {
      uncommitted.current = false
      window.clearTimeout(commitTimer.current)
      // React skips a style equal to its last render, even where a live write has since moved the row.
      writeLiveRowPositions(virtualizer, stickyHeaderIndexes)
    }
    const { onChange } = virtualizer.options
    virtualizer.setOptions({
      ...virtualizer.options,
      onChange: (instance, sync) => {
        if (pendingCardResize.current && !sync) {
          uncommitted.current = true
          const needed = writeLiveRowPositions(instance, stickyHeaderIndexes)
          // The virtualizer's own handler flushes a render before paint while this is set.
          pendingCardResize.current = needed === 'pin-header'
          if (needed === 'nothing') {
            window.clearTimeout(commitTimer.current)
            commitTimer.current = window.setTimeout(commitRowPositions, COMMIT_DELAY_MS)
            return
          }
        }
        onChange(instance, sync)
      }
    })
  })
  useEffect(() => () => window.clearTimeout(commitTimer.current), [])
}
